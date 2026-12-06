/**
 * VisualVerifyDriver — Playwright E2E visual verification recorder for REAL environments.
 * Zero mock HTML allowed; emits deterministic [PHASE] progress markers for Console UI.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
  Request,
  Response,
} from "playwright-core";
import {
  auditNetworkOrigin,
  isLocalUrl,
  normalizeOrigin,
  type NetworkAuditResult,
  type NetworkLogEntry,
  type ValidatedEnvConfig,
} from "./env-orchestrator.js";

export type PlaywrightStorageStateData = Exclude<BrowserContextOptions["storageState"], string | undefined>;

function effectivePort(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.port || (u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "");
  } catch {
    return "";
  }
}

export function loadRemappedStorageState(
  filePath: string,
  targetOrigin: string,
  originalOrigin?: string
): PlaywrightStorageStateData {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Storage state not found: ${absPath}. Run 'pr-delivery auth-save' first.`);
  }
  let raw: Partial<PlaywrightStorageStateData>;
  try {
    raw = JSON.parse(fs.readFileSync(absPath, "utf-8")) as Partial<PlaywrightStorageStateData>;
  } catch (err) {
    throw new Error(`Invalid storage state JSON (${absPath}): ${(err as Error).message}`);
  }
  const rawCookies = Array.isArray(raw.cookies) ? raw.cookies : [];
  const rawOrigins = Array.isArray(raw.origins) ? raw.origins : [];

  const targetIsLocal = Boolean(targetOrigin) && isLocalUrl(targetOrigin);
  const targetHost = (() => {
    try {
      return targetOrigin ? new URL(targetOrigin).hostname.toLowerCase() : "";
    } catch {
      return "";
    }
  })();
  const LOOPBACK_COOKIE_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  const cookies = rawCookies.map((c) => {
    if (!targetIsLocal || !targetHost || !c.domain) return { ...c };
    const cleanDomain = String(c.domain).replace(/^\./, "").toLowerCase();
    if (LOOPBACK_COOKIE_HOSTS.has(cleanDomain) && cleanDomain !== targetHost) {
      return { ...c, domain: targetHost };
    }
    return { ...c };
  });
  const origPort = originalOrigin ? effectivePort(originalOrigin) : "";

  const origins = rawOrigins.map((entry) => {
    const ls = Array.isArray(entry.localStorage) ? [...entry.localStorage] : [];
    if (!targetIsLocal || !entry.origin || entry.origin === targetOrigin) {
      return { origin: entry.origin, localStorage: ls };
    }
    if (isLocalUrl(entry.origin)) {
      const entryPort = effectivePort(entry.origin);
      if (
        (originalOrigin && entry.origin === originalOrigin) ||
        (origPort && entryPort === origPort) ||
        rawOrigins.length === 1
      ) {
        return { origin: targetOrigin, localStorage: ls };
      }
    }
    return { origin: entry.origin, localStorage: ls };
  });

  return { cookies, origins };
}

export interface SubtitleCue {
  startMs: number;
  endMs: number | null;
  text: string;
}

export interface AcCapture {
  acId: string;
  caption: string;
  passed: boolean;
  filePath: string;
  relativePath: string;
  videoTimeSec: number;
}

export interface VisualVerifyFinalizeResult {
  outDir: string;
  videoPath: string | null;
  srtPath: string;
  tablePath: string;
  metaPath: string;
  networkProofPath: string;
  networkAudit: NetworkAuditResult | null;
  captures: AcCapture[];
}

interface OverlayWindow extends Window {
  __AI_VERIFY_OVERLAY_INSTALLED__?: boolean;
  __aiVerify?: {
    moveCursor(x: number, y: number): void;
    clickRipple(x: number, y: number): void;
    setSubtitle(badge: string, text: string): void;
    setHighlight(rect: { x: number; y: number; width: number; height: number } | null, tag: string): void;
  };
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

export function sanitizeNavigationUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  return `${u.origin}${u.pathname}`;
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
    lines.push("### Runtime Environment Proof (No Mock HTML)");
    lines.push(`- **Environment Mode:** \`${envMeta.envMode}\`${envMeta.portPolicy ? ` (Port Policy: \`${envMeta.portPolicy}\`)` : ""}`);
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
  if (captures.some((c) => Boolean(c.relativePath))) {
    lines.push(
      "",
      "> _Note: Screenshot links above reference local files in the evidence folder. When pasting into a GitHub PR description, upload/drag-and-drop the `.png` files so GitHub hosts the images._"
    );
  }
  lines.push("");
  return lines.join("\n");
}

const OVERLAY_INIT_SCRIPT = (): void => {
  const win = window as OverlayWindow;
  if (win.__AI_VERIFY_OVERLAY_INSTALLED__) return;
  win.__AI_VERIFY_OVERLAY_INSTALLED__ = true;

  function ensureOverlay(): HTMLElement | null {
    if (!document.body) return null;
    let root = document.getElementById("__ai_verify_root");
    if (root) return root;

    if (!document.getElementById("__ai_verify_style")) {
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
    }

    root = document.createElement("div");
    root.id = "__ai_verify_root";

    const highlight = document.createElement("div");
    highlight.id = "__ai_highlight";
    const highlightTag = document.createElement("div");
    highlightTag.id = "__ai_highlight_tag";
    highlight.appendChild(highlightTag);

    const subtitle = document.createElement("div");
    subtitle.id = "__ai_subtitle";

    const cursor = document.createElement("div");
    cursor.id = "__ai_cursor";
    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("viewBox", "0 0 28 28");
    svg.setAttribute("width", "28");
    svg.setAttribute("height", "28");
    const pathEl = document.createElementNS(svgNs, "path");
    pathEl.setAttribute("d", "M4 2 L4 23 L10.2 17.4 L14.6 25.5 L17.9 23.8 L13.4 15.8 L21.5 15.2 Z");
    pathEl.setAttribute("fill", "#111827");
    pathEl.setAttribute("stroke", "#FFFFFF");
    pathEl.setAttribute("stroke-width", "2");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
    cursor.appendChild(svg);

    root.append(highlight, subtitle, cursor);
    document.body.appendChild(root);
    return root;
  }

  win.__aiVerify = {
    moveCursor(x: number, y: number) {
      ensureOverlay();
      const el = document.getElementById("__ai_cursor");
      if (el) {
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
      }
    },
    clickRipple(x: number, y: number) {
      const root = ensureOverlay();
      if (!root) return;
      const r = document.createElement("div");
      r.className = "__ai_ripple";
      r.style.left = `${x}px`;
      r.style.top = `${y}px`;
      root.appendChild(r);
      setTimeout(() => r.remove(), 600);
    },
    setSubtitle(badge: string, text: string) {
      ensureOverlay();
      const sub = document.getElementById("__ai_subtitle");
      if (!sub) return;
      if (!text) {
        sub.style.display = "none";
        return;
      }
      sub.style.display = "block";
      sub.replaceChildren();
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
  public readonly page: Page;
  public readonly outDir: string;
  public readonly title: string;
  public readonly viewport: { width: number; height: number };
  public readonly envMeta: ValidatedEnvConfig | null;
  private startedAt: number;
  private cursorPos = { x: 40, y: 40 };
  private stepIndex = 0;
  private cues: SubtitleCue[] = [];
  private captures: AcCapture[] = [];
  private usedCaptureFiles = new Set<string>();
  private networkLog: NetworkLogEntry[] = [];
  private navigatedUrls: string[] = [];
  private currentAppId: string | null = null;
  private injectedOriginStorage = new Set<string>();
  private visitedOrigins = new Set<string>();

  constructor(
    page: Page,
    {
      outDir,
      title = "",
      viewport = { width: 1280, height: 720 },
      envMeta = null,
    }: {
      outDir: string;
      title?: string;
      viewport?: { width: number; height: number };
      envMeta?: ValidatedEnvConfig | null;
    }
  ) {
    this.page = page;
    this.outDir = path.resolve(outDir);
    this.title = title;
    this.viewport = viewport;
    this.envMeta = envMeta;
    const firstAppKey = envMeta?.apps ? Object.keys(envMeta.apps)[0] : null;
    this.currentAppId = firstAppKey ? firstAppKey.toLowerCase() : null;
    this.startedAt = Date.now();
    fs.mkdirSync(this.outDir, { recursive: true });
  }

  async init(): Promise<void> {
    await this.page.addInitScript(OVERLAY_INIT_SCRIPT);
    this.page.on("response", (res) => {
      try {
        const req = res.request();
        const url = req.url();
        if (url.startsWith("http://") || url.startsWith("https://")) {
          if (req.isNavigationRequest() && req.frame() === this.page.mainFrame()) {
            this.navigatedUrls.push(sanitizeNavigationUrl(url));
          }
          this.networkLog.push(sanitizeNetworkEntry(req, res));
        }
      } catch {
        // ignore aborted requests
      }
    });
  }

  private async _syncOverlay(): Promise<void> {
    await this.page.evaluate(OVERLAY_INIT_SCRIPT);
    await this.page.evaluate(({ x, y }) => (window as OverlayWindow).__aiVerify?.moveCursor(x, y), this.cursorPos);
  }

  private _recordCue(badge: string, text: string): void {
    const now = Date.now() - this.startedAt;
    if (this.cues.length > 0 && this.cues[this.cues.length - 1].endMs === null) {
      this.cues[this.cues.length - 1].endMs = now;
    }
    this.cues.push({ startMs: now, endMs: null, text: badge ? `[${badge}] ${text}` : text });
  }

  async switchApp(
    appId: string,
    {
      routePath = "",
      waitUntil = "domcontentloaded",
    }: { routePath?: string; waitUntil?: "domcontentloaded" | "networkidle" | "load" } = {}
  ): Promise<string> {
    const cleanId = String(appId || "").trim().toLowerCase();
    const app = this.envMeta?.apps?.[cleanId];
    if (!app) {
      const available = Object.keys(this.envMeta?.apps || {}).join(", ") || "(none)";
      throw new Error(
        `[BLOCKED] App '${appId}' is not active in this verify run (available: ${available}). Pass --apps ${cleanId} or configure it in Apps & Environments.`
      );
    }
    const targetUrl = routePath ? new URL(routePath, app.url).toString() : app.url;
    const prevApp = this.currentAppId ? this.envMeta?.apps?.[this.currentAppId] : null;
    const isSwitchingPortal = this.currentAppId !== cleanId;
    const countAppsOnOrigin = (origin: string): number =>
      Object.values(this.envMeta?.apps || {}).filter((a) => a.origin === origin).length;
    const returningFromOtherOriginToShared =
      Boolean(isSwitchingPortal && prevApp && prevApp.origin !== app.origin && this.visitedOrigins.has(app.origin) && countAppsOnOrigin(app.origin) > 1);

    if (isSwitchingPortal) {
      await this.page.context().clearCookies();
      // If switching between portals sharing one origin (or leaving a shared origin for another origin),
      // clear current origin localStorage & update __pr_delivery_active_app in sessionStorage so
      // previously registered addInitScript hooks for other portals on that origin stay inert
      // across A -> B -> A, A -> B -> public, and A -> B -> otherOrigin -> A round-trips.
      if (prevApp && (prevApp.origin === app.origin || countAppsOnOrigin(prevApp.origin) > 1)) {
        const nextActiveToken = prevApp.origin === app.origin ? cleanId : "__inactive__";
        try {
          await this.page.evaluate((nextAppId: string) => {
            try {
              window.localStorage.clear();
              window.sessionStorage.setItem("__pr_delivery_active_app", nextAppId);
              for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
                const key = window.sessionStorage.key(i);
                if (key && key.startsWith("__pr_delivery_ls_seeded_")) {
                  window.sessionStorage.removeItem(key);
                }
              }
            } catch {
              // ignore about:blank / restricted storage
            }
          }, nextActiveToken);
        } catch {
          // ignore if page hasn't navigated yet
        }
      }
    }

    let pendingOriginLocalStorage: Array<{ name: string; value: string }> = [];
    if (app.storageState) {
      const remapped = loadRemappedStorageState(app.storageState, app.origin, app.originalOrigin);
      const ctx = this.page.context();
      if (remapped.cookies.length > 0) {
        await ctx.addCookies(remapped.cookies);
      }
      const originEntry = remapped.origins.find((o) => o.origin === app.origin);
      pendingOriginLocalStorage = originEntry?.localStorage || [];
      const storageKey = `${app.origin}|${cleanId}|${path.resolve(app.storageState)}`;
      if (originEntry?.localStorage?.length && !this.injectedOriginStorage.has(storageKey)) {
        this.injectedOriginStorage.add(storageKey);
        const items = originEntry.localStorage;
        await this.page.addInitScript(
          ({ expectedOrigin, targetAppId, seedFlag, entries }) => {
            if (window.location.origin === expectedOrigin) {
              try {
                const activeApp = window.sessionStorage.getItem("__pr_delivery_active_app");
                if (activeApp && activeApp !== targetAppId) return;
                if (window.sessionStorage.getItem(seedFlag) === "1") return;
                for (const item of entries) {
                  window.localStorage.setItem(item.name, item.value);
                }
                window.sessionStorage.setItem(seedFlag, "1");
              } catch {
                // ignore storage quota errors
              }
            }
          },
          {
            expectedOrigin: app.origin,
            targetAppId: cleanId,
            seedFlag: `__pr_delivery_ls_seeded_${cleanId}`,
            entries: items,
          }
        );
      }
    }

    this.currentAppId = cleanId;
    await this.page.goto(targetUrl, { waitUntil });
    if (returningFromOtherOriginToShared) {
      try {
        await this.page.evaluate((nextAppId: string) => {
          try {
            window.localStorage.clear();
            window.sessionStorage.setItem("__pr_delivery_active_app", nextAppId);
            for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
              const key = window.sessionStorage.key(i);
              if (key && key.startsWith("__pr_delivery_ls_seeded_")) {
                window.sessionStorage.removeItem(key);
              }
            }
          } catch {
            // ignore restricted storage
          }
        }, cleanId);
      } catch {
        // ignore evaluate failures
      }
      if (pendingOriginLocalStorage.length > 0) {
        await this.page.goto(targetUrl, { waitUntil });
      }
    }
    this.visitedOrigins.add(app.origin);
    await this.step(`APP:${cleanId.toUpperCase()}`, `Switched portal -> ${cleanId} (${targetUrl})`, 350);
    return targetUrl;
  }

  async step(acId: string, text: string, pauseMs = 500): Promise<void> {
    this.stepIndex += 1;
    const badge = acId ? `${acId} · Step ${this.stepIndex}` : `Step ${this.stepIndex}`;
    await this._syncOverlay();
    await this.page.evaluate(({ b, t }) => (window as OverlayWindow).__aiVerify?.setSubtitle(b, t), {
      b: badge,
      t: text,
    });
    this._recordCue(badge, text);
    if (pauseMs > 0) await this.page.waitForTimeout(pauseMs);
  }

  async highlight(locator: Locator, tag = ""): Promise<{ x: number; y: number; width: number; height: number }> {
    await this._syncOverlay();
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Cannot highlight '${tag}': element has no visible bounding box.`);
    await this.page.evaluate(({ r, t }) => (window as OverlayWindow).__aiVerify?.setHighlight(r, t), { r: box, t: tag });
    return box;
  }

  async moveTo(x: number, y: number, steps = 20): Promise<void> {
    await this._syncOverlay();
    const { x: sx, y: sy } = this.cursorPos;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const nx = Math.round(sx + (x - sx) * ease);
      const ny = Math.round(sy + (y - sy) * ease);
      await this.page.mouse.move(nx, ny);
      await this.page.evaluate(({ cx, cy }) => (window as OverlayWindow).__aiVerify?.moveCursor(cx, cy), {
        cx: nx,
        cy: ny,
      });
      await this.page.waitForTimeout(16);
    }
    this.cursorPos = { x, y };
  }

  async click(
    locator: Locator,
    acId: string,
    subtitle: string,
    { tag = acId, pauseAfterMs = 450 }: { tag?: string; pauseAfterMs?: number } = {}
  ): Promise<void> {
    await this.step(acId, subtitle, 250);
    const box = await this.highlight(locator, tag);
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    await this.moveTo(cx, cy, 22);
    await this.page.evaluate(({ x, y }) => (window as OverlayWindow).__aiVerify?.clickRipple(x, y), { x: cx, y: cy });
    await locator.click();
    await this.page.waitForTimeout(pauseAfterMs);
  }

  async type(
    locator: Locator,
    value: string | number,
    acId: string,
    subtitle: string,
    { tag = acId, clear = true, delayMs = 65, pauseAfterMs = 450 } = {}
  ): Promise<void> {
    await this.step(acId, subtitle, 250);
    const box = await this.highlight(locator, tag);
    const cx = Math.round(box.x + Math.min(box.width / 2, 48));
    const cy = Math.round(box.y + box.height / 2);
    await this.moveTo(cx, cy, 20);
    await this.page.evaluate(({ x, y }) => (window as OverlayWindow).__aiVerify?.clickRipple(x, y), { x: cx, y: cy });
    await locator.click();
    if (clear) await locator.fill("");
    await locator.pressSequentially(String(value), { delay: delayMs });
    await this.page.waitForTimeout(pauseAfterMs);
  }

  async captureAC(
    acId: string,
    locator: Locator,
    caption: string,
    { passed = true, boxLabel = null }: { passed?: boolean; boxLabel?: string | null } = {}
  ): Promise<string> {
    await this.step(acId, caption, 280);
    await this.highlight(locator, boxLabel || `[${acId}] ${passed ? "✓" : "✗"}`);
    await this.page.waitForTimeout(280);
    const videoTimeSec = Math.max(0, Math.round((Date.now() - this.startedAt) / 100) / 10);
    const baseName = acId.replace(/[^A-Za-z0-9_-]+/g, "_") || "AC";
    let safeName = `${baseName}.png`;
    let suffix = 2;
    while (this.usedCaptureFiles.has(safeName)) {
      safeName = `${baseName}_${suffix}.png`;
      suffix += 1;
    }
    this.usedCaptureFiles.add(safeName);
    const filePath = path.join(this.outDir, safeName);
    await this.page.screenshot({ path: filePath, fullPage: false });
    this.captures.push({ acId, caption, passed, filePath, relativePath: safeName, videoTimeSec });
    console.log(`[CAPTURE] ${acId} @ ${videoTimeSec}s -> ${safeName}`);
    return filePath;
  }

  /**
   * Best-effort cleanup when a verify script throws mid-run so Playwright flushes the video
   * cleanly and writes diagnostic `network-proof.json` instead of leaving orphaned hex `.webm` files.
   */
  async flushOnError(context: BrowserContext): Promise<void> {
    try {
      const videoObj = this.page.video();
      await context.close();
      if (videoObj) {
        const rawWebm = await videoObj.path();
        const targetWebm = path.join(this.outDir, "demo.webm");
        if (rawWebm !== targetWebm && fs.existsSync(rawWebm)) {
          fs.copyFileSync(rawWebm, targetWebm);
          fs.unlinkSync(rawWebm);
        }
      }
      const networkProofPath = path.join(this.outDir, "network-proof.json");
      if (!fs.existsSync(networkProofPath)) {
        fs.writeFileSync(
          networkProofPath,
          JSON.stringify(
            {
              environment: this.envMeta,
              navigatedUrls: this.navigatedUrls,
              aborted: true,
              apiCalls: this.networkLog.filter((n) => n.isApi),
            },
            null,
            2
          ),
          "utf-8"
        );
      }
    } catch {
      // Best-effort diagnostics only; never mask the original script error
    }
  }

  async finalize(
    context: BrowserContext,
    {
      strictOrigin = true,
      requireApiCalls = false,
      failOn5xx = true,
      failOnFailedAc = true,
      requireCaptures = true,
      ignoreOrigins = [],
    }: {
      strictOrigin?: boolean;
      requireApiCalls?: boolean;
      failOn5xx?: boolean;
      failOnFailedAc?: boolean;
      requireCaptures?: boolean;
      ignoreOrigins?: string[];
    } = {}
  ): Promise<VisualVerifyFinalizeResult> {
    console.log("[PHASE] Finalizing artifacts & auditing backend origin");
    const endMs = Date.now() - this.startedAt;
    const durationSec = Math.max(0, Math.round((endMs / 1000) * 10) / 10);
    if (this.cues.length > 0 && this.cues[this.cues.length - 1].endMs === null) {
      this.cues[this.cues.length - 1].endMs = endMs + 500;
    }

    if (this.envMeta && this.navigatedUrls.length === 0) {
      const orphanVideo = this.page.video();
      await context.close();
      if (orphanVideo) {
        try {
          const rawWebm = await orphanVideo.path();
          if (rawWebm && fs.existsSync(rawWebm)) fs.unlinkSync(rawWebm);
        } catch {
          // best-effort cleanup
        }
      }
      throw new Error("[BLOCKED] No live HTTP/HTTPS navigation detected (mock HTML is forbidden for PR evidence).");
    }

    const feOrigin = this.envMeta?.feUrl ? normalizeOrigin(this.envMeta.feUrl) : null;
    const networkAudit = this.envMeta
      ? auditNetworkOrigin(this.networkLog, {
          envMode: this.envMeta.envMode,
          expectedApiOrigin: this.envMeta.expectedApiOrigin,
          feOrigin,
          feOrigins: this.envMeta.feOrigins || (feOrigin ? [feOrigin] : []),
          requireApiCalls,
          ignoreOrigins,
        })
      : null;

    const videoObj = this.page.video();
    await context.close();

    let finalVideoFile: string | null = null;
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
          const remuxed = path.join(this.outDir, "demo.seekable.webm");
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
    }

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
          `[BLOCKED] Zero live API calls observed in mode '${this.envMeta?.envMode}' (--require-api-calls enabled).`
        );
      }
      const bad = networkAudit.wrongOriginCalls.map((c) => `${c.method} ${c.origin}${c.pathname}`).join(", ");
      throw new Error(
        `[BLOCKED] Backend origin mismatch in mode '${this.envMeta?.envMode}'! Expected '${this.envMeta?.expectedApiOrigin}', got: ${bad}`
      );
    }

    if (failOn5xx && networkAudit && networkAudit.serverErrors.length > 0) {
      const errs = networkAudit.serverErrors.map((c) => `${c.method} ${c.pathname} (${c.status})`).join(", ");
      throw new Error(`[BLOCKED] Backend 5xx server error(s) observed during visual verification: ${errs}`);
    }

    if (requireCaptures && this.captures.length === 0) {
      throw new Error(
        "[BLOCKED] Zero AC screenshots captured via driver.captureAC() (Rule E4). Bind real assertions or pass --allow-zero-ac."
      );
    }

    const failedCaptures = this.captures.filter((c) => !c.passed);
    if (failOnFailedAc && failedCaptures.length > 0) {
      const ids = failedCaptures.map((c) => c.acId).join(", ");
      throw new Error(`[BLOCKED] ${failedCaptures.length} AC capture(s) marked FAILED: ${ids}`);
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
