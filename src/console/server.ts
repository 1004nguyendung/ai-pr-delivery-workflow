/**
 * Zero-dependency Local Control Console Server (127.0.0.1:4310).
 * Protected against DNS rebinding, cross-site CSRF, and path traversal.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probeHttp } from "../env-orchestrator.js";
import { cleanupEvidenceDir } from "../evidence-uploader.js";
import { listOpenSpecChanges } from "../openspec-bridge.js";
import { appendUsageLog, parseUsageLog } from "../usage-log.js";
import {
  defaultConfigPath,
  expandHomePath,
  getActiveProfile,
  loadConfig,
  redactConfigForClient,
  resolveProfileApps,
  resolveProfileProjectDir,
  saveConfig,
  type DeliveryConfig,
} from "./config-store.js";
import { JobRunner } from "./runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled location is dist/src/console/server.js -> 3 levels up is repository root
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const PUBLIC_DIR = path.join(REPO_ROOT, "src", "console", "public");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml",
};

const ALLOWED_LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isAllowedLocalRequest(
  headers: IncomingHttpHeaders | Record<string, string | undefined>,
  method = "GET"
): { ok: boolean; reason: string | null } {
  const hostHeader = String(headers?.host || "").trim();
  if (hostHeader) {
    try {
      const h = new URL(`http://${hostHeader}`).hostname.toLowerCase();
      if (!ALLOWED_LOCAL_HOSTS.has(h)) return { ok: false, reason: `Forbidden Host header: ${h}` };
    } catch {
      return { ok: false, reason: "Malformed Host header" };
    }
  }
  const originHeader = String(headers?.origin || "").trim();
  if (originHeader) {
    try {
      const o = new URL(originHeader).hostname.toLowerCase();
      if (!ALLOWED_LOCAL_HOSTS.has(o)) return { ok: false, reason: `Forbidden cross-site Origin: ${originHeader}` };
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
  }
  const fetchSite = String(headers?.["sec-fetch-site"] || "").trim().toLowerCase();
  if (["POST", "PUT", "DELETE", "PATCH"].includes(method.toUpperCase()) && fetchSite === "cross-site") {
    return { ok: false, reason: "Forbidden cross-site mutating request" };
  }
  return { ok: true, reason: null };
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage, maxBytes = 256 * 1024): Promise<T> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString("utf-8");
    if (raw.length > maxBytes) throw new Error("Request body too large");
  }
  return (raw ? JSON.parse(raw) : {}) as T;
}

export function listEvidenceRuns(evidenceRoot: string) {
  if (!fs.existsSync(evidenceRoot)) return [];
  const topDirs = fs
    .readdirSync(evidenceRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(evidenceRoot, d.name);
      try {
        return {
          runId: d.name,
          dir,
          updatedAt: fs.statSync(dir).mtime.toISOString(),
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is { runId: string; dir: string; updatedAt: string } => x !== null)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 30);

  return topDirs
    .map(({ runId, dir, updatedAt }) => {
      try {
        const files = fs.readdirSync(dir).filter((f) => !f.startsWith("."));
        const readOpt = (f: string) =>
          fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf-8") : "";
        let networkProof: unknown = null;
        const npRaw = readOpt("network-proof.json");
        if (npRaw) {
          try {
            networkProof = JSON.parse(npRaw);
          } catch {
            networkProof = null;
          }
        }
        let meta: unknown = null;
        const metaRaw = readOpt("evidence-meta.json");
        if (metaRaw) {
          try {
            meta = JSON.parse(metaRaw);
          } catch {
            meta = null;
          }
        }
        const metaObj = meta as { videoFile?: string } | null;
        const video = files.includes("demo.mp4")
          ? "demo.mp4"
          : files.includes("demo.webm")
            ? "demo.webm"
            : metaObj?.videoFile && files.includes(metaObj.videoFile)
              ? metaObj.videoFile
              : null;
        return {
          runId,
          updatedAt,
          video,
          screenshots: files.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f)).sort(),
          meta,
          networkProof,
          evidenceTableMd: readOpt("evidence-table.md"),
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export function resolveSafeEvidenceDir(evidenceRoot: string, runId: string | null): string | null {
  if (!runId) return null;
  if (runId.includes("..") || runId.includes("/") || runId.includes("\\")) return null;
  const rootAbs = path.resolve(evidenceRoot);
  const candidate = path.resolve(rootAbs, runId);
  if (!candidate.startsWith(rootAbs + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) return null;
  return candidate;
}

export function resolveSafeEvidenceFile(
  evidenceRoot: string,
  runId: string | null,
  fileName: string | null
): string | null {
  if (!runId || !fileName) return null;
  if ([runId, fileName].some((s) => s.includes("..") || s.includes("/") || s.includes("\\"))) return null;
  const rootAbs = path.resolve(evidenceRoot);
  const candidate = path.resolve(rootAbs, runId, fileName);
  if (!candidate.startsWith(rootAbs + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  return candidate;
}

export function createConsoleServer({
  configPath = defaultConfigPath(),
  repoRoot = REPO_ROOT,
}: {
  configPath?: string;
  repoRoot?: string;
} = {}): { server: Server; runner: JobRunner } {
  const runner = new JobRunner({ repoRoot, configPath });

  const server = http.createServer(async (req, res) => {
    try {
      const guard = isAllowedLocalRequest(req.headers, req.method || "GET");
      if (!guard.ok) return sendJson(res, 403, { error: guard.reason });

      const url = new URL(req.url || "/", "http://127.0.0.1");
      const { pathname } = url;

      if (req.method === "GET" && pathname === "/api/config") {
        return sendJson(res, 200, { config: redactConfigForClient(loadConfig(configPath)), configPath });
      }
      if (req.method === "PUT" && pathname === "/api/config") {
        const saved = saveConfig(await readJsonBody<Partial<DeliveryConfig>>(req), configPath);
        return sendJson(res, 200, { config: redactConfigForClient(saved), configPath });
      }
      if (req.method === "POST" && pathname === "/api/health-check") {
        const body = await readJsonBody<{
          profileId?: string;
          feHealthUrl?: string;
          beHealthUrl?: string;
          feUrl?: string;
          beUrl?: string;
          apps?: Array<{ id?: string; name?: string; url?: string; healthUrl?: string }>;
        }>(req);
        const cfg = loadConfig(configPath);
        const profile = cfg.profiles.find((p) => p.id === body.profileId) || getActiveProfile(cfg);
        const hasExplicitFe = body.feHealthUrl !== undefined || body.feUrl !== undefined;
        const configuredApps =
          Array.isArray(body.apps) && body.apps.length > 0
            ? body.apps.map((a, idx) => ({
                id: String(a.id || `app-${idx + 1}`),
                name: String(a.name || a.id || `App ${idx + 1}`),
                url: String(a.url || "").trim(),
                healthUrl: String(a.healthUrl || "").trim(),
              }))
            : hasExplicitFe
              ? [
                  {
                    id: "default",
                    name: "Frontend",
                    url: String(body.feUrl || "").trim(),
                    healthUrl: String(body.feHealthUrl || "").trim(),
                  },
                ]
              : resolveProfileApps(profile);
        const feUrl =
          body.feHealthUrl ||
          body.feUrl ||
          configuredApps[0]?.healthUrl ||
          configuredApps[0]?.url ||
          profile.feHealthUrl ||
          profile.feUrl;
        const hasExplicitBe = body.beHealthUrl !== undefined || body.beUrl !== undefined;
        const beUrl = hasExplicitBe
          ? String(body.beHealthUrl || body.beUrl || "").trim()
          : profile.beHealthUrl || profile.beUrl;

        const [be, ...appProbes] = await Promise.all([
          beUrl ? probeHttp(beUrl, 3500) : Promise.resolve({ ok: false, status: 0, error: "Not set" }),
          ...configuredApps.map(async (app) => {
            const target = app.healthUrl || app.url;
            const probe = target
              ? await probeHttp(target, 3500)
              : { ok: false, status: 0, error: "Not set" };
            return { id: app.id, name: app.name, url: target, ...probe };
          }),
        ]);
        const fe = appProbes[0]
          ? { url: appProbes[0].url, ok: appProbes[0].ok, status: appProbes[0].status, error: appProbes[0].error }
          : feUrl
            ? { url: feUrl, ...(await probeHttp(feUrl, 3500)) }
            : { url: "", ok: false, status: 0, error: "Not set" };

        return sendJson(res, 200, {
          checkedAt: new Date().toISOString(),
          fe,
          be: { url: beUrl, ...be },
          apps: appProbes,
        });
      }

      if (req.method === "GET" && pathname === "/api/openspec") {
        const cfg = loadConfig(configPath);
        const profile = getActiveProfile(cfg);
        const explicit = expandHomePath(url.searchParams.get("project") || "");
        const layer = (url.searchParams.get("layer") || "").toLowerCase();
        if (!explicit && layer && layer !== "fe") {
          try {
            const strictDir = resolveProfileProjectDir(profile, repoRoot, layer, { strict: true });
            const info = listOpenSpecChanges(strictDir);
            return sendJson(res, 200, {
              ...info,
              isWorkflowSelfRepo: path.resolve(strictDir) === path.resolve(repoRoot),
            });
          } catch (err) {
            return sendJson(res, 200, {
              initialized: false,
              missingWorkingDir: true,
              appId: layer,
              error: err instanceof Error ? err.message : String(err),
              projectDir: "",
              openspecDir: "",
              changes: [],
              mainSpecsCount: 0,
              isWorkflowSelfRepo: false,
            });
          }
        }
        const projectDir = explicit || resolveProfileProjectDir(profile, repoRoot, layer);
        const info = listOpenSpecChanges(projectDir);
        return sendJson(res, 200, {
          ...info,
          isWorkflowSelfRepo: path.resolve(projectDir) === path.resolve(repoRoot),
        });
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        return sendJson(res, 200, { jobs: runner.listJobs() });
      }
      if (req.method === "POST" && pathname === "/api/jobs/run") {
        const body = await readJsonBody<{ action: string; params?: Record<string, unknown>; profileId?: string }>(req);
        const cfg = loadConfig(configPath);
        let profile = getActiveProfile(cfg);
        if (body.profileId) {
          const found = cfg.profiles.find((p) => p.id === body.profileId);
          if (!found) {
            return sendJson(res, 400, { error: `Workspace profile '${body.profileId}' not found.` });
          }
          profile = found;
        }
        const job = runner.startJob(body.action, body.params || {}, cfg, profile);
        return sendJson(res, 201, { job });
      }

      const stopMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/stop$/);
      if (req.method === "POST" && stopMatch) {
        const job = runner.stopJob(stopMatch[1]);
        return job ? sendJson(res, 200, { job }) : sendJson(res, 404, { error: "Job not found" });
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
        const unsub = runner.subscribe(jobId, ({ event, payload }) => {
          if (res.writableEnded || res.destroyed) {
            unsub();
            return;
          }
          res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
          if (event === "done") {
            unsub();
            res.end();
          }
        });
        req.on("close", () => unsub());
        return;
      }

      if (req.method === "GET" && pathname === "/api/evidence") {
        const cfg = loadConfig(configPath);
        return sendJson(res, 200, { evidenceRoot: cfg.evidenceRoot, runs: listEvidenceRuns(cfg.evidenceRoot) });
      }
      if (req.method === "POST" && pathname === "/api/evidence/open") {
        const body = await readJsonBody<{ runId?: string }>(req);
        const cfg = loadConfig(configPath);
        const dir = resolveSafeEvidenceDir(cfg.evidenceRoot, body.runId || null);
        if (!dir) return sendJson(res, 404, { error: "Evidence run folder not found" });
        const opener =
          process.env.PR_DELIVERY_FOLDER_OPENER ||
          (process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open");
        const opened = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
          const child = spawn(opener, [dir], { detached: true, stdio: "ignore" });
          child.once("error", (err) => resolve({ ok: false, error: `Failed to launch '${opener}': ${err.message}` }));
          child.once("spawn", () => {
            child.unref();
            resolve({ ok: true });
          });
        });
        if (!opened.ok) return sendJson(res, 500, { error: opened.error || "Failed to open folder", dir });
        return sendJson(res, 200, { ok: true, dir });
      }
      if (req.method === "DELETE" && pathname === "/api/evidence") {
        const body = await readJsonBody<{ runId?: string }>(req);
        const cfg = loadConfig(configPath);
        const dir = resolveSafeEvidenceDir(cfg.evidenceRoot, body.runId || null);
        if (!dir) return sendJson(res, 404, { error: "Evidence run folder not found" });
        cleanupEvidenceDir(dir, cfg.evidenceRoot);
        if (body.runId) runner.clearEvidenceRunId(body.runId);
        return sendJson(res, 200, { deleted: true, runId: body.runId });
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
          const m = range.match(/^bytes=(\d+)-(\d*)$/);
          if (m) {
            const start = parseInt(m[1], 10);
            const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
            if (stat.size === 0 || Number.isNaN(start) || start >= stat.size || start > end) {
              res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
              res.end();
              return;
            }
            res.writeHead(206, {
              "Content-Range": `bytes ${start}-${end}/${stat.size}`,
              "Accept-Ranges": "bytes",
              "Content-Length": end - start + 1,
              "Content-Type": mime,
            });
            const stream = fs.createReadStream(filePath, { start, end });
            stream.on("error", () => {
              if (!res.writableEnded) res.end();
            });
            stream.pipe(res);
            return;
          }
        }
        res.writeHead(200, { "Content-Type": mime, "Content-Length": stat.size, "Accept-Ranges": "bytes" });
        const stream = fs.createReadStream(filePath);
        stream.on("error", () => {
          if (!res.writableEnded) res.end();
        });
        stream.pipe(res);
        return;
      }

      if (req.method === "GET" && pathname === "/api/logs") {
        const cfg = loadConfig(configPath);
        const exists = fs.existsSync(cfg.usageLogFile);
        const parsed = parseUsageLog(exists ? fs.readFileSync(cfg.usageLogFile, "utf-8") : "");
        return sendJson(res, 200, {
          logFile: cfg.usageLogFile,
          exists,
          rows: [...parsed.rows].reverse(),
          summary: parsed.summary,
        });
      }
      if (req.method === "POST" && pathname === "/api/logs") {
        const body = await readJsonBody<{
          task?: string;
          type?: string;
          mode?: string;
          baselineMin?: number;
          durationMin?: number;
          stepsAuto?: number;
          status?: string;
          note?: string;
        }>(req);
        const cfg = loadConfig(configPath);
        const resLog = await appendUsageLog(
          {
            task: String(body.task || "").trim(),
            type: String(body.type || "FULLSTACK").trim(),
            mode: String(body.mode || "full").trim(),
            baselineMin: Number(body.baselineMin ?? 0),
            durationMin: Number(body.durationMin ?? 0),
            stepsAuto: Number(body.stepsAuto ?? 9),
            status: String(body.status || "PASS").trim(),
            note: String(body.note || "").trim(),
          },
          cfg.usageLogFile
        );
        return sendJson(res, 201, resLog);
      }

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
          const stream = fs.createReadStream(assetPath);
          stream.on("error", () => {
            if (!res.writableEnded) res.end();
          });
          stream.pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return { server, runner };
}

export function closeServerGracefully(
  server: Server,
  runner: JobRunner,
  onDone?: () => void,
  { graceMs = 2000 }: { graceMs?: number } = {}
): void {
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    if (onDone) onDone();
  };

  const forceTimer = setTimeout(finish, graceMs + 1500);
  forceTimer.unref();

  const jobsDone = runner.stopAllRunningJobsAsync(graceMs).catch(() => {});
  const serverClosed = new Promise<void>((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
  });

  Promise.all([serverClosed, jobsDone]).finally(finish);
}

export function startConsoleServer(port = 4310): Server {
  const { server, runner } = createConsoleServer();
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    closeServerGracefully(server, runner, () => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `[ALERT] Port ${port} is already in use on 127.0.0.1. Open http://127.0.0.1:${port} or start another instance via 'pr-delivery console --port ${port + 1}'.`
      );
    } else {
      console.error(`[ALERT] Console server error: ${err.message}`);
    }
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[OK] PR Delivery Control Console running at http://127.0.0.1:${port}`);
    console.log(`[INFO] Local-only bind (127.0.0.1). Config stored outside Git at: ${defaultConfigPath()}`);
  });
  return server;
}
