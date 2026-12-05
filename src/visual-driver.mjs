/**
 * VisualVerifyDriver — Playwright E2E visual verification recorder for REAL environments.
 * Zero mock HTML allowed; emits deterministic [PHASE] progress markers for Console UI.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditNetworkOrigin, normalizeOrigin } from "./env-orchestrator.mjs";

function findPlaywrightFfmpeg() {
  const roots = [
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ];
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

export function formatSrtTime(ms) {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

export function buildSrt(cues) {
  return (
    cues
      .map((cue, idx) => {
        const start = formatSrtTime(cue.startMs);
        const end = formatSrtTime(Math.max(cue.endMs, cue.startMs + 400));
        const text = String(cue.text || "").replace(/\r?\n/g, " ").trim();
        return `${idx + 1}\n${start} --> ${end}\n${text}\n`;
      })
      .join("\n") + (cues.length ? "\n" : "")
  );
}

export function escapeMdCell(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

export function sanitizeNetworkEntry(req, res) {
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

export function buildEvidenceTableMarkdown({ title, videoFile, captures, envMeta, networkAudit }) {
  const lines = [`## AC Verification & Visual Evidence${title ? ` — ${title}` : ""}`, ""];
  if (envMeta) {
    lines.push("### Runtime Environment Proof (No Mock HTML)");
    lines.push(`- **Environment Mode:** \`${envMeta.envMode}\``);
    lines.push(`- **Frontend Target URL:** \`${envMeta.feUrl}\``);
    lines.push(`- **Backend Target URL:** \`${envMeta.beUrl}\``);
    if (networkAudit) {
      lines.push(
        `- **Verified Live API Calls:** \`${networkAudit.totalApiCalls}\` (Origin Integrity: ${
          networkAudit.originValid ? "✅ Verified" : "❌ Mismatch Detected"
        }, 5xx Errors: \`${networkAudit.serverErrors.length}\`)`
      );
      lines.push(`- **Network Proof Artifact:** \`network-proof.json\``);
    }
    lines.push("");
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
  lines.push("");
  return lines.join("\n");
}

const OVERLAY_INIT_SCRIPT = () => {
  if (window.__AI_VERIFY_OVERLAY_INSTALLED__) return;
  window.__AI_VERIFY_OVERLAY_INSTALLED__ = true;

  function ensureOverlay() {
    if (!document.body) return null;
    let root = document.getElementById("__ai_verify_root");
    if (root) return root;

    const style = document.createElement("style");
    style.id = "__ai_verify_style";
    style.textContent = `
      #__ai_verify_root { position:fixed; inset:0; pointer-events:none; z-index:2147483647; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
      #__ai_cursor { position:fixed; top:0; left:0; width:28px; height:28px; transform:translate(-3px,-3px); transition:transform .03s linear; filter:drop-shadow(0 2px 4px rgba(0,0,0,.45)); }
      .__ai_ripple { position:fixed; width:14px; height:14px; margin:-7px 0 0 -7px; border-radius:9999px; border:3px solid #E11D48; background:rgba(225,29,72,.25); animation:__ai_ripple_anim .55s ease-out forwards; }
      @keyframes __ai_ripple_anim { 0%{transform:scale(.6);opacity:1} 100%{transform:scale(3.6);opacity:0} }
      #__ai_highlight { position:fixed; display:none; border:3.5px solid #E11D48; border-radius:8px; background:rgba(225,29,72,.08); box-shadow:0 0 0 3px rgba(255,255,255,.85),0 8px 24px rgba(225,29,72,.28); box-sizing:border-box; }
      #__ai_highlight_tag { position:absolute; right:-2px; top:-32px; background:#E11D48; color:#FFF; font-size:13px; font-weight:700; padding:4px 10px; border-radius:6px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,.3); }
      #__ai_subtitle { position:fixed; left:50%; bottom:22px; transform:translateX(-50%); max-width:88vw; background:rgba(15,23,42,.92); color:#F8FAFC; border:1.5px solid rgba(248,250,252,.22); border-radius:10px; padding:10px 18px; font-size:16px; line-height:1.4; font-weight:600; text-align:center; box-shadow:0 10px 28px rgba(0,0,0,.45); display:none; }
      #__ai_subtitle .__ai_sub_badge { display:inline-block; background:#E11D48; color:#FFF; font-size:12px; font-weight:800; padding:2px 8px; border-radius:5px; margin-right:8px; vertical-align:middle; }
    `;
    document.head.appendChild(style);

    root = document.createElement("div");
    root.id = "__ai_verify_root";
    root.innerHTML = `
      <div id="__ai_highlight"><div id="__ai_highlight_tag"></div></div>
      <div id="__ai_subtitle"></div>
      <div id="__ai_cursor">
        <svg viewBox="0 0 28 28" width="28" height="28" xmlns="http://www.w3.org/2000/svg">
          <path d="M4 2 L4 23 L10.2 17.4 L14.6 25.5 L17.9 23.8 L13.4 15.8 L21.5 15.2 Z" fill="#111827" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>
        </svg>
      </div>
    `;
    document.body.appendChild(root);
    return root;
  }

  window.__aiVerify = {
    moveCursor(x, y) {
      ensureOverlay();
      const el = document.getElementById("__ai_cursor");
      if (el) {
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
      }
    },
    clickRipple(x, y) {
      const root = ensureOverlay();
      if (!root) return;
      const r = document.createElement("div");
      r.className = "__ai_ripple";
      r.style.left = `${x}px`;
      r.style.top = `${y}px`;
      root.appendChild(r);
      setTimeout(() => r.remove(), 600);
    },
    setSubtitle(badge, text) {
      ensureOverlay();
      const sub = document.getElementById("__ai_subtitle");
      if (!sub) return;
      if (!text) {
        sub.style.display = "none";
        return;
      }
      sub.style.display = "block";
      sub.innerHTML = "";
      if (badge) {
        const span = document.createElement("span");
        span.className = "__ai_sub_badge";
        span.textContent = badge;
        sub.appendChild(span);
      }
      sub.appendChild(document.createTextNode(text));
    },
    setHighlight(rect, tag) {
      ensureOverlay();
      const box = document.getElementById("__ai_highlight");
      const tagEl = document.getElementById("__ai_highlight_tag");
      if (!box || !tagEl) return;
      if (!rect) {
        box.style.display = "none";
        return;
      }
      const pad = 6;
      const left = Math.max(2, rect.x - pad);
      const top = Math.max(2, rect.y - pad);
      const width = Math.max(8, rect.width + pad * 2);
      const height = Math.max(8, rect.height + pad * 2);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      box.style.display = "block";
      tagEl.textContent = tag || "";
      tagEl.style.display = tag ? "block" : "none";
      tagEl.style.top = top < 36 ? `${height + 6}px` : "-32px";
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureOverlay);
  } else {
    ensureOverlay();
  }
};

export class VisualVerifyDriver {
  constructor(page, { outDir, title = "", viewport = { width: 1280, height: 720 }, envMeta = null }) {
    this.page = page;
    this.outDir = path.resolve(outDir);
    this.title = title;
    this.viewport = viewport;
    this.envMeta = envMeta;
    this.startedAt = Date.now();
    this.cursorPos = { x: 40, y: 40 };
    this.stepIndex = 0;
    this.cues = [];
    this.captures = [];
    this.networkLog = [];
    this.navigatedUrls = [];
    fs.mkdirSync(this.outDir, { recursive: true });
  }

  async init() {
    await this.page.addInitScript(OVERLAY_INIT_SCRIPT);
    this.page.on("response", (res) => {
      try {
        const req = res.request();
        const url = req.url();
        if (url.startsWith("http://") || url.startsWith("https://")) {
          if (req.isNavigationRequest() && req.frame() === this.page.mainFrame()) {
            this.navigatedUrls.push(url);
          }
          this.networkLog.push(sanitizeNetworkEntry(req, res));
        }
      } catch {
        // ignore aborted requests
      }
    });
  }

  async _syncOverlay() {
    await this.page.evaluate(OVERLAY_INIT_SCRIPT);
    await this.page.evaluate(({ x, y }) => window.__aiVerify?.moveCursor(x, y), this.cursorPos);
  }

  _recordCue(badge, text) {
    const now = Date.now() - this.startedAt;
    if (this.cues.length > 0 && this.cues[this.cues.length - 1].endMs === null) {
      this.cues[this.cues.length - 1].endMs = now;
    }
    this.cues.push({ startMs: now, endMs: null, text: badge ? `[${badge}] ${text}` : text });
  }

  async step(acId, text, pauseMs = 500) {
    this.stepIndex += 1;
    const badge = acId ? `${acId} · Step ${this.stepIndex}` : `Step ${this.stepIndex}`;
    await this._syncOverlay();
    await this.page.evaluate(({ b, t }) => window.__aiVerify?.setSubtitle(b, t), { b: badge, t: text });
    this._recordCue(badge, text);
    if (pauseMs > 0) await this.page.waitForTimeout(pauseMs);
  }

  async highlight(locator, tag = "") {
    await this._syncOverlay();
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Cannot highlight '${tag}': element has no visible bounding box.`);
    await this.page.evaluate(({ r, t }) => window.__aiVerify?.setHighlight(r, t), { r: box, t: tag });
    return box;
  }

  async moveTo(x, y, steps = 20) {
    await this._syncOverlay();
    const { x: sx, y: sy } = this.cursorPos;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const nx = Math.round(sx + (x - sx) * ease);
      const ny = Math.round(sy + (y - sy) * ease);
      await this.page.mouse.move(nx, ny);
      await this.page.evaluate(({ cx, cy }) => window.__aiVerify?.moveCursor(cx, cy), { cx: nx, cy: ny });
      await this.page.waitForTimeout(16);
    }
    this.cursorPos = { x, y };
  }

  async click(locator, acId, subtitle, { tag = acId, pauseAfterMs = 450 } = {}) {
    await this.step(acId, subtitle, 250);
    const box = await this.highlight(locator, tag);
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    await this.moveTo(cx, cy, 22);
    await this.page.evaluate(({ x, y }) => window.__aiVerify?.clickRipple(x, y), { x: cx, y: cy });
    await locator.click();
    await this.page.waitForTimeout(pauseAfterMs);
  }

  async type(locator, value, acId, subtitle, { tag = acId, clear = true, delayMs = 65, pauseAfterMs = 450 } = {}) {
    await this.step(acId, subtitle, 250);
    const box = await this.highlight(locator, tag);
    const cx = Math.round(box.x + Math.min(box.width / 2, 48));
    const cy = Math.round(box.y + box.height / 2);
    await this.moveTo(cx, cy, 20);
    await this.page.evaluate(({ x, y }) => window.__aiVerify?.clickRipple(x, y), { x: cx, y: cy });
    await locator.click();
    if (clear) await locator.fill("");
    await locator.pressSequentially(String(value), { delay: delayMs });
    await this.page.waitForTimeout(pauseAfterMs);
  }

  async captureAC(acId, locator, caption, { passed = true, boxLabel = null } = {}) {
    await this.step(acId, caption, 280);
    await this.highlight(locator, boxLabel || `[${acId}] ${passed ? "✓" : "✗"}`);
    await this.page.waitForTimeout(280);
    const videoTimeSec = Math.max(0, Math.round((Date.now() - this.startedAt) / 100) / 10);
    const safeName = `${acId.replace(/[^A-Za-z0-9_-]+/g, "_")}.png`;
    const filePath = path.join(this.outDir, safeName);
    await this.page.screenshot({ path: filePath, fullPage: false });
    this.captures.push({ acId, caption, passed, filePath, relativePath: safeName, videoTimeSec });
    console.log(`[CAPTURE] ${acId} @ ${videoTimeSec}s -> ${safeName}`);
    return filePath;
  }

  async finalize(context, { strictOrigin = true, requireApiCalls = false } = {}) {
    console.log("[PHASE] Finalizing artifacts & auditing backend origin");
    const endMs = Date.now() - this.startedAt;
    if (this.cues.length > 0 && this.cues[this.cues.length - 1].endMs === null) {
      this.cues[this.cues.length - 1].endMs = endMs + 500;
    }

    if (this.envMeta && this.navigatedUrls.length === 0) {
      await context.close();
      throw new Error("[BLOCKED] No live HTTP/HTTPS navigation detected (mock HTML is forbidden for PR evidence).");
    }

    const feOrigin = this.envMeta?.feUrl ? normalizeOrigin(this.envMeta.feUrl) : null;
    const networkAudit = this.envMeta
      ? auditNetworkOrigin(this.networkLog, {
          envMode: this.envMeta.envMode,
          expectedApiOrigin: this.envMeta.expectedApiOrigin,
          feOrigin,
          requireApiCalls,
        })
      : null;

    const videoObj = this.page.video();
    await context.close();

    let finalVideoFile = null;
    if (videoObj) {
      const rawWebm = await videoObj.path();
      const targetWebm = path.join(this.outDir, "demo.webm");
      if (rawWebm !== targetWebm && fs.existsSync(rawWebm)) {
        fs.copyFileSync(rawWebm, targetWebm);
        fs.unlinkSync(rawWebm);
      }
      finalVideoFile = "demo.webm";

      const targetMp4 = path.join(this.outDir, "demo.mp4");
      let convertedMp4 = false;
      try {
        execFileSync(
          "ffmpeg",
          ["-y", "-i", targetWebm, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-crf", "22", targetMp4],
          { stdio: "ignore" }
        );
        finalVideoFile = "demo.mp4";
        convertedMp4 = true;
      } catch {
        convertedMp4 = false;
      }

      // If MP4 transcode unavailable, remux WebM with Playwright's bundled ffmpeg to inject seek cues & duration
      if (!convertedMp4 && fs.existsSync(targetWebm)) {
        const pwFfmpeg = findPlaywrightFfmpeg();
        if (pwFfmpeg) {
          const remuxed = path.join(this.outDir, "demo.seekable.webm");
          try {
            execFileSync(pwFfmpeg, ["-y", "-i", targetWebm, "-c", "copy", remuxed], { stdio: "ignore" });
            if (fs.existsSync(remuxed) && fs.statSync(remuxed).size > 0) {
              fs.renameSync(remuxed, targetWebm);
            }
          } catch {
            if (fs.existsSync(remuxed)) fs.unlinkSync(remuxed);
          }
        }
      }
    }

    const durationSec = Math.round(((Date.now() - this.startedAt) / 1000) * 10) / 10;
    const evidenceMeta = {
      title: this.title,
      generatedAt: new Date().toISOString(),
      videoFile: finalVideoFile,
      durationSec,
      captures: this.captures.map(({ acId, caption, passed, relativePath, videoTimeSec }) => ({
        acId,
        caption,
        passed,
        relativePath,
        videoTimeSec,
      })),
      cues: this.cues.map((c, idx) => ({
        index: idx + 1,
        startSec: Math.round((c.startMs / 1000) * 10) / 10,
        endSec: Math.round((Math.max(c.endMs ?? c.startMs + 400, c.startMs + 400) / 1000) * 10) / 10,
        text: c.text,
      })),
    };
    const metaPath = path.join(this.outDir, "evidence-meta.json");
    fs.writeFileSync(metaPath, JSON.stringify(evidenceMeta, null, 2), "utf-8");

    const networkProofPath = path.join(this.outDir, "network-proof.json");
    fs.writeFileSync(
      networkProofPath,
      JSON.stringify(
        {
          environment: this.envMeta,
          navigatedUrls: this.navigatedUrls,
          audit: networkAudit,
          apiCalls: this.networkLog.filter((n) => n.isApi),
        },
        null,
        2
      ),
      "utf-8"
    );

    const srtPath = path.join(this.outDir, "subtitles.srt");
    fs.writeFileSync(srtPath, buildSrt(this.cues), "utf-8");

    const tableMd = buildEvidenceTableMarkdown({
      title: this.title,
      videoFile: finalVideoFile,
      captures: this.captures,
      envMeta: this.envMeta,
      networkAudit,
    });
    const tablePath = path.join(this.outDir, "evidence-table.md");
    fs.writeFileSync(tablePath, tableMd, "utf-8");

    if (strictOrigin && networkAudit && !networkAudit.originValid) {
      if (networkAudit.missingApiCalls) {
        throw new Error(
          `[BLOCKED] Zero live API calls observed in mode '${this.envMeta.envMode}' (--require-api-calls enabled).`
        );
      }
      const bad = networkAudit.wrongOriginCalls.map((c) => `${c.method} ${c.origin}${c.pathname}`).join(", ");
      throw new Error(
        `[BLOCKED] Backend origin mismatch in mode '${this.envMeta.envMode}'! Expected '${this.envMeta.expectedApiOrigin}', got: ${bad}`
      );
    }

    return {
      outDir: this.outDir,
      videoPath: finalVideoFile ? path.join(this.outDir, finalVideoFile) : null,
      srtPath,
      tablePath,
      metaPath,
      networkProofPath,
      networkAudit,
      captures: this.captures,
    };
  }
}

export async function launchBrowser(playwright, { headless = true } = {}) {
  const attempts = [{ channel: "chrome", headless }, { headless }];
  let lastErr = null;
  for (const opts of attempts) {
    try {
      return await playwright.chromium.launch(opts);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Failed to launch Chrome/Chromium via Playwright: ${lastErr?.message || lastErr}`);
}
