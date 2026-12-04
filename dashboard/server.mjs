#!/usr/bin/env node
/**
 * Zero-dependency Local Control Console Server (127.0.0.1:4310).
 *
 * Features:
 *  - Hot-reloadable project environment profiles (~/.pr-delivery-config.json)
 *  - Live FE + BE health check probing
 *  - Realtime SSE job execution, progress bar & streaming logs
 *  - Visual Evidence viewer (HTML5 video + DOM-boxed AC screenshots + network-proof.json)
 *  - Usage log table & summary metrics (~/.pr-delivery-usage-log.md)
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probeHttp } from "../visual-verify/src/env_orchestrator.mjs";
import {
  defaultConfigPath,
  getActiveProfile,
  loadConfig,
  saveConfig,
} from "./config_store.mjs";
import { JobRunner } from "./runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml",
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

const ALLOWED_LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Guard localhost server against DNS rebinding and cross-site browser CSRF.
 */
export function isAllowedLocalRequest(headers, method = "GET") {
  const hostHeader = String(headers?.host || "").trim();
  if (hostHeader) {
    try {
      const parsedHost = new URL(`http://${hostHeader}`).hostname.toLowerCase();
      if (!ALLOWED_LOCAL_HOSTS.has(parsedHost)) {
        return { ok: false, reason: `Forbidden Host header: ${parsedHost}` };
      }
    } catch {
      return { ok: false, reason: "Malformed Host header" };
    }
  }

  const originHeader = String(headers?.origin || "").trim();
  if (originHeader) {
    try {
      const parsedOrigin = new URL(originHeader).hostname.toLowerCase();
      if (!ALLOWED_LOCAL_HOSTS.has(parsedOrigin)) {
        return { ok: false, reason: `Forbidden cross-site Origin: ${originHeader}` };
      }
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
  }

  const fetchSite = String(headers?.["sec-fetch-site"] || "").trim().toLowerCase();
  if (["POST", "PUT", "DELETE", "PATCH"].includes(method.toUpperCase()) && fetchSite === "cross-site") {
    return { ok: false, reason: "Forbidden cross-site mutating request (Sec-Fetch-Site: cross-site)" };
  }

  return { ok: true, reason: null };
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString("utf-8");
    if (raw.length > maxBytes) {
      throw new Error("Request body too large");
    }
  }
  return raw ? JSON.parse(raw) : {};
}

export function parseUsageLogMarkdown(content) {
  const rows = [];
  for (const line of String(content || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) continue;
    const inner = trimmed.slice(1, -1);
    const cols = inner.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
    if (cols.length !== 9) continue;
    if (cols[0] === "Timestamp" || cols[0].startsWith(":---") || cols[0].startsWith("---")) continue;
    rows.push({
      timestamp: cols[0],
      task: cols[1],
      type: cols[2],
      mode: cols[3],
      baselineMin: Number(cols[4]) || 0,
      actualMin: Number(cols[5]) || 0,
      autoSteps: cols[6],
      status: cols[7],
      notes: cols[8],
    });
  }

  const totalRuns = rows.length;
  const passRuns = rows.filter((r) => r.status.toUpperCase() === "PASS").length;
  const totalBaseline = rows.reduce((s, r) => s + r.baselineMin, 0);
  const totalActual = rows.reduce((s, r) => s + r.actualMin, 0);
  const totalAuto = rows.reduce((s, r) => s + (parseInt(r.autoSteps.split("/")[0], 10) || 0), 0);
  const timeSaved = totalBaseline - totalActual;
  return {
    rows: rows.reverse(),
    summary: {
      totalRuns,
      passRuns,
      failRuns: totalRuns - passRuns,
      passRatePct: totalRuns ? Math.round((passRuns / totalRuns) * 1000) / 10 : 0,
      avgBaselineMin: totalRuns ? Math.round((totalBaseline / totalRuns) * 10) / 10 : 0,
      avgActualMin: totalRuns ? Math.round((totalActual / totalRuns) * 10) / 10 : 0,
      totalTimeSavedMin: Math.round(timeSaved * 10) / 10,
      timeSavedPct: totalBaseline > 0 ? Math.round((timeSaved / totalBaseline) * 1000) / 10 : 0,
      avgAutomationPct: totalRuns ? Math.round((totalAuto / (totalRuns * 10)) * 1000) / 10 : 0,
    },
  };
}

export function listEvidenceRuns(evidenceRoot) {
  if (!fs.existsSync(evidenceRoot)) return [];
  const entries = fs
    .readdirSync(evidenceRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dirPath = path.join(evidenceRoot, d.name);
      const st = fs.statSync(dirPath);
      const files = fs.readdirSync(dirPath).filter((f) => !f.startsWith("."));
      const video = files.find((f) => f === "demo.mp4" || f === "demo.webm") || null;
      const screenshots = files.filter((f) => f.endsWith(".png") || f.endsWith(".jpg")).sort();
      let networkProof = null;
      const npPath = path.join(dirPath, "network-proof.json");
      if (fs.existsSync(npPath)) {
        try {
          networkProof = JSON.parse(fs.readFileSync(npPath, "utf-8"));
        } catch {
          networkProof = null;
        }
      }
      let evidenceTableMd = "";
      const etPath = path.join(dirPath, "evidence-table.md");
      if (fs.existsSync(etPath)) {
        evidenceTableMd = fs.readFileSync(etPath, "utf-8");
      }
      let subtitlesSrt = "";
      const srtPath = path.join(dirPath, "subtitles.srt");
      if (fs.existsSync(srtPath)) {
        subtitlesSrt = fs.readFileSync(srtPath, "utf-8");
      }
      return {
        runId: d.name,
        updatedAt: st.mtime.toISOString(),
        video,
        screenshots,
        networkProof,
        evidenceTableMd,
        subtitlesSrt,
      };
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return entries.slice(0, 30);
}

export function resolveSafeEvidenceFile(evidenceRoot, runId, fileName) {
  if (!runId || !fileName) return null;
  if (runId.includes("..") || runId.includes("/") || runId.includes("\\")) return null;
  if (fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) return null;
  const rootAbs = path.resolve(evidenceRoot);
  const candidate = path.resolve(rootAbs, runId, fileName);
  if (!candidate.startsWith(rootAbs + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  return candidate;
}

export function createDashboardServer({
  configPath = defaultConfigPath(),
  repoRoot = REPO_ROOT,
} = {}) {
  const runner = new JobRunner({ repoRoot });

  const server = http.createServer(async (req, res) => {
    try {
      const guard = isAllowedLocalRequest(req.headers, req.method);
      if (!guard.ok) {
        return sendJson(res, 403, { error: guard.reason });
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const { pathname } = url;

      // --- Config (Realtime Hot-Reload Env & Profiles) ---
      if (req.method === "GET" && pathname === "/api/config") {
        const cfg = loadConfig(configPath);
        return sendJson(res, 200, { config: cfg, configPath });
      }
      if (req.method === "PUT" && pathname === "/api/config") {
        const body = await readJsonBody(req);
        const saved = saveConfig(body, configPath);
        return sendJson(res, 200, { config: saved, configPath });
      }

      // --- Realtime Health Check for FE + BE ---
      if (req.method === "POST" && pathname === "/api/health-check") {
        const body = await readJsonBody(req);
        const cfg = loadConfig(configPath);
        const profile =
          cfg.profiles.find((p) => p.id === body.profileId) || getActiveProfile(cfg);
        const feTarget = body.feHealthUrl || profile.feHealthUrl || body.feUrl || profile.feUrl;
        const beTarget = body.beHealthUrl || profile.beHealthUrl || body.beUrl || profile.beUrl;
        const [fe, be] = await Promise.all([
          feTarget ? probeHttp(feTarget, 3500) : Promise.resolve({ ok: false, status: 0, error: "Not set" }),
          beTarget ? probeHttp(beTarget, 3500) : Promise.resolve({ ok: false, status: 0, error: "Not set" }),
        ]);
        return sendJson(res, 200, {
          checkedAt: new Date().toISOString(),
          fe: { url: feTarget, ...fe },
          be: { url: beTarget, ...be },
        });
      }

      // --- Jobs & Realtime SSE Stream ---
      if (req.method === "GET" && pathname === "/api/jobs") {
        return sendJson(res, 200, { jobs: runner.listJobs() });
      }
      if (req.method === "POST" && pathname === "/api/jobs/run") {
        const body = await readJsonBody(req);
        const cfg = loadConfig(configPath);
        const profile =
          cfg.profiles.find((p) => p.id === body.profileId) || getActiveProfile(cfg);
        const job = runner.startJob(body.action, body.params || {}, cfg, profile);
        return sendJson(res, 201, { job });
      }

      const stopMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/stop$/);
      if (req.method === "POST" && stopMatch) {
        const job = runner.stopJob(stopMatch[1]);
        if (!job) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, { job });
      }

      const streamMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/stream$/);
      if (req.method === "GET" && streamMatch) {
        const jobId = streamMatch[1];
        const snapshot = runner.getJob(jobId);
        if (!snapshot) return sendJson(res, 404, { error: "Job not found" });

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

        if (snapshot.status !== "running") {
          res.end();
          return;
        }
        const unsubscribe = runner.subscribe(jobId, ({ event, payload }) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
          if (event === "done") {
            unsubscribe();
            res.end();
          }
        });
        req.on("close", () => unsubscribe());
        return;
      }

      // --- Visual Evidence Runs & Static Media ---
      if (req.method === "GET" && pathname === "/api/evidence") {
        const cfg = loadConfig(configPath);
        const runs = listEvidenceRuns(cfg.evidenceRoot);
        return sendJson(res, 200, { evidenceRoot: cfg.evidenceRoot, runs });
      }
      if (req.method === "GET" && pathname === "/api/evidence-file") {
        const cfg = loadConfig(configPath);
        const filePath = resolveSafeEvidenceFile(
          cfg.evidenceRoot,
          url.searchParams.get("run"),
          url.searchParams.get("file")
        );
        if (!filePath) return sendJson(res, 404, { error: "Evidence file not found" });
        const ext = path.extname(filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || "application/octet-stream";
        const stat = fs.statSync(filePath);
        const range = req.headers.range;
        if (range && (ext === ".webm" || ext === ".mp4")) {
          const m = range.match(/bytes=(\d+)-(\d*)/);
          if (m) {
            const start = parseInt(m[1], 10);
            const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
            res.writeHead(206, {
              "Content-Range": `bytes ${start}-${end}/${stat.size}`,
              "Accept-Ranges": "bytes",
              "Content-Length": end - start + 1,
              "Content-Type": mime,
            });
            fs.createReadStream(filePath, { start, end }).pipe(res);
            return;
          }
        }
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": stat.size,
          "Accept-Ranges": "bytes",
        });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      // --- Usage Logs & Summary Metrics ---
      if (req.method === "GET" && pathname === "/api/logs") {
        const cfg = loadConfig(configPath);
        const exists = fs.existsSync(cfg.usageLogFile);
        const content = exists ? fs.readFileSync(cfg.usageLogFile, "utf-8") : "";
        const parsed = parseUsageLogMarkdown(content);
        return sendJson(res, 200, { logFile: cfg.usageLogFile, exists, ...parsed });
      }

      // --- Static UI Assets ---
      if (req.method === "GET") {
        const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const assetPath = path.resolve(PUBLIC_DIR, rel);
        if (!assetPath.startsWith(PUBLIC_DIR + path.sep) && assetPath !== path.join(PUBLIC_DIR, "index.html")) {
          return sendJson(res, 403, { error: "Forbidden" });
        }
        if (fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
          const ext = path.extname(assetPath).toLowerCase();
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": "no-cache",
          });
          fs.createReadStream(assetPath).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err.message || String(err) });
    }
  });

  return { server, runner };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4310);
  const host = "127.0.0.1";
  const { server } = createDashboardServer();
  server.listen(port, host, () => {
    console.log(`[OK] AI PR Delivery Local Control Console running at http://${host}:${port}`);
    console.log(`[INFO] Local-only bind (127.0.0.1). Config stored outside Git at: ${defaultConfigPath()}`);
  });
}
