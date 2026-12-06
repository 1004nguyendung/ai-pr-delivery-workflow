/**
 * Visual Verification Artifact Builders (SRT, Markdown tables, Network sanitization, FFmpeg transcoding & Browser launch).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser, Request, Response, Video } from "playwright-core";
import type { NetworkAuditResult, NetworkLogEntry, ValidatedEnvConfig } from "../env-orchestrator.js";

export function sanitizeNavigationUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  return `${u.origin}${u.pathname}`;
}

export function resolveAppRouteUrl(baseUrl: string, routePath = ""): string {
  const trimmed = String(routePath || "").trim();
  if (!trimmed) return baseUrl;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const normalizedRoute = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (basePath && normalizedRoute !== basePath && !normalizedRoute.startsWith(`${basePath}/`)) {
    return `${base.origin}${basePath}${normalizedRoute}`;
  }
  return `${base.origin}${normalizedRoute}`;
}

export function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

export function buildSrt(cues: Array<{ startMs: number; endMs: number | null; text: string }>): string {
  return (
    cues
      .map((cue, idx) => {
        const start = formatSrtTime(cue.startMs);
        const end = formatSrtTime(Math.max(cue.endMs ?? cue.startMs + 400, cue.startMs + 400));
        const text = String(cue.text || "").replace(/\r?\n/g, " ").trim();
        return `${idx + 1}\n${start} --> ${end}\n${text}\n`;
      })
      .join("\n") + (cues.length ? "\n" : "")
  );
}

export function escapeMdCell(value: unknown): string {
  return String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

export function sanitizeNetworkEntry(
  req: Pick<Request, "url" | "method" | "resourceType">,
  res: Pick<Response, "status">
): NetworkLogEntry {
  const u = new URL(req.url());
  const rtype = req.resourceType();
  return {
    method: req.method(),
    origin: u.origin,
    pathname: u.pathname, // Strips query string to avoid token/secret leaks
    resourceType: rtype,
    isApi: rtype === "xhr" || rtype === "fetch",
    status: res.status(),
  };
}

export function buildRuntimeEnvProofLines(
  envMeta: ValidatedEnvConfig,
  networkAudit?: NetworkAuditResult | null,
  { includeArtifactLine = false }: { includeArtifactLine?: boolean } = {}
): string[] {
  const lines: string[] = [
    "### Runtime Environment Proof (No Mock HTML)",
    `- **Environment Mode:** \`${envMeta.envMode}\`${envMeta.portPolicy ? ` (Port Policy: \`${envMeta.portPolicy}\`)` : ""}`,
  ];
  const appEntries = Object.values(envMeta.apps || {});
  if (appEntries.length > 1) {
    lines.push(
      `- **Frontend Apps (${appEntries.length}):** ${appEntries.map((a) => `\`${a.id}\` (\`${a.url}\`)`).join(", ")}`
    );
  } else {
    lines.push(`- **Frontend Target URL:** \`${envMeta.feUrl}\``);
  }
  lines.push(`- **Backend Target URL:** \`${envMeta.beUrl}\``);
  if (networkAudit) {
    lines.push(
      `- **Verified Live API Calls:** \`${networkAudit.totalApiCalls}\` (Origin Integrity: ${
        networkAudit.originValid ? "✅ Verified" : "❌ Mismatch Detected"
      }, 5xx Errors: \`${networkAudit.serverErrors.length}\`)`
    );
    if (includeArtifactLine) {
      lines.push(`- **Network Proof Artifact:** \`network-proof.json\``);
    }
  }
  lines.push("");
  return lines;
}

export function buildEvidenceTableMarkdown({
  title,
  videoFile,
  captures,
  envMeta,
  networkAudit,
}: {
  title?: string;
  videoFile?: string | null;
  captures: Array<{ acId: string; caption: string; passed: boolean; relativePath?: string }>;
  envMeta?: ValidatedEnvConfig | null;
  networkAudit?: NetworkAuditResult | null;
}): string {
  const lines = [`## AC Verification & Visual Evidence${title ? ` — ${title}` : ""}`, ""];
  if (envMeta) {
    lines.push(...buildRuntimeEnvProofLines(envMeta, networkAudit, { includeArtifactLine: true }));
  }
  if (videoFile) {
    lines.push(`- **Recorded E2E Demo Video (Cursor + Subtitles):** \`${videoFile}\``);
    lines.push(`- **Subtitle Track:** \`subtitles.srt\``);
    lines.push("");
  }
  lines.push("| AC ID | Verification Step / Expected Outcome | Status | Annotated Screenshot Evidence |");
  lines.push("| :--- | :--- | :-: | :--- |");
  for (const cap of captures) {
    const statusBadge = cap.passed ? "✅ Pass" : "❌ Fail";
    const imgRef = cap.relativePath ? `![${escapeMdCell(cap.acId)}](${cap.relativePath})` : "*(no image)*";
    lines.push(`| ${escapeMdCell(cap.acId)} | ${escapeMdCell(cap.caption)} | ${statusBadge} | ${imgRef} |`);
  }
  if (captures.some((c) => Boolean(c.relativePath))) {
    lines.push(
      "",
      "> _Note: Screenshot links above reference local files in the evidence folder. When pasting into a GitHub PR description, upload/drag-and-drop the `.png` files so GitHub hosts the images._"
    );
  }
  lines.push("");
  return lines.join("\n");
}

function findPlaywrightFfmpeg(): string | null {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : null,
  ].filter((r): r is string => Boolean(r));
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs.readdirSync(r)) {
      if (!d.startsWith("ffmpeg-")) continue;
      for (const name of ["ffmpeg-mac", "ffmpeg-linux", "ffmpeg-win64.exe"]) {
        const candidate = path.join(r, d, name);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

export async function finalizeVideoRecording(videoObj: Video | null, outDir: string): Promise<string | null> {
  if (!videoObj) return null;
  const rawWebm = await videoObj.path();
  const targetWebm = path.join(outDir, "demo.webm");
  if (rawWebm !== targetWebm && fs.existsSync(rawWebm)) {
    fs.copyFileSync(rawWebm, targetWebm);
    fs.unlinkSync(rawWebm);
  }
  let finalVideoFile = "demo.webm";

  const targetMp4 = path.join(outDir, "demo.mp4");
  let convertedMp4 = false;
  try {
    execFileSync(
      "ffmpeg",
      ["-y", "-i", targetWebm, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-crf", "22", targetMp4],
      { stdio: "ignore", timeout: 60000 }
    );
    if (fs.existsSync(targetMp4) && fs.statSync(targetMp4).size > 0) {
      finalVideoFile = "demo.mp4";
      convertedMp4 = true;
      try {
        if (fs.existsSync(targetWebm)) fs.unlinkSync(targetWebm);
      } catch {
        // keep webm if unlink fails
      }
    }
  } catch {
    convertedMp4 = false;
  }

  if (!convertedMp4 && fs.existsSync(targetWebm)) {
    const pwFfmpeg = findPlaywrightFfmpeg();
    if (pwFfmpeg) {
      const remuxed = path.join(outDir, "demo.seekable.webm");
      try {
        execFileSync(pwFfmpeg, ["-y", "-i", targetWebm, "-c", "copy", remuxed], {
          stdio: "ignore",
          timeout: 60000,
        });
        if (fs.existsSync(remuxed) && fs.statSync(remuxed).size > 0) {
          fs.renameSync(remuxed, targetWebm);
        }
      } catch {
        if (fs.existsSync(remuxed)) fs.unlinkSync(remuxed);
      }
    }
  }
  return finalVideoFile;
}

export async function launchBrowser(
  playwright: typeof import("playwright-core"),
  { headless = true }: { headless?: boolean } = {}
): Promise<Browser> {
  const attempts = [{ channel: "chrome" as const, headless }, { headless }];
  let lastErr: unknown = null;
  for (const opts of attempts) {
    try {
      return await playwright.chromium.launch(opts);
    } catch (err) {
      lastErr = err;
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed to launch Chrome/Chromium via Playwright: ${msg}`);
}
