/**
 * VisualVerifyDriver — Playwright E2E visual verification recorder for REAL environments.
 * Zero mock HTML allowed; emits deterministic [PHASE] progress markers for Console UI.
 */

import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import {
  auditNetworkOrigin,
  normalizeOrigin,
  type NetworkAuditResult,
  type NetworkLogEntry,
  type ValidatedEnvConfig,
} from "./env-orchestrator.js";
import {
  buildEvidenceTableMarkdown,
  buildSrt,
  finalizeVideoRecording,
  resolveAppRouteUrl,
  sanitizeNavigationUrl,
  sanitizeNetworkEntry,
} from "./visual/artifacts.js";
import { OVERLAY_INIT_SCRIPT, type OverlayWindow } from "./visual/overlay.js";
import { loadRemappedStorageState } from "./visual/storage-state.js";

export * from "./visual/artifacts.js";
export * from "./visual/storage-state.js";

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
            this.visitedOrigins.add(new URL(url).origin);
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

  private async _clearOriginStorageAndSetActive(nextAppId: string): Promise<boolean> {
    try {
      return await this.page.evaluate((appToken: string) => {
        try {
          window.localStorage.clear();
          window.sessionStorage.setItem("__pr_delivery_active_app", appToken);
          for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
            const key = window.sessionStorage.key(i);
            if (key && key.startsWith("__pr_delivery_ls_seeded_")) {
              window.sessionStorage.removeItem(key);
            }
          }
          return true;
        } catch {
          return false;
        }
      }, nextAppId);
    } catch {
      return false;
    }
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
    const targetUrl = resolveAppRouteUrl(app.url, routePath);
    const prevApp = this.currentAppId ? this.envMeta?.apps?.[this.currentAppId] : null;
    const isSwitchingPortal = this.currentAppId !== cleanId;
    const countAppsOnOrigin = (origin: string): number =>
      Object.values(this.envMeta?.apps || {}).filter((a) => a.origin === origin).length;
    const isSharedTargetOrigin = countAppsOnOrigin(app.origin) > 1;

    let clearedPreNav = false;
    const returningFromOtherOriginToShared = Boolean(
      isSwitchingPortal && prevApp && prevApp.origin !== app.origin && isSharedTargetOrigin && this.visitedOrigins.has(app.origin)
    );

    if (isSwitchingPortal) {
      await this.page.context().clearCookies();
      if (prevApp && (prevApp.origin === app.origin || countAppsOnOrigin(prevApp.origin) > 1)) {
        const nextActiveToken = prevApp.origin === app.origin ? cleanId : "__inactive__";
        clearedPreNav = await this._clearOriginStorageAndSetActive(nextActiveToken);
        if (prevApp.origin !== app.origin && clearedPreNav) {
          this.visitedOrigins.add(prevApp.origin);
        }
      }
    }

    const startingFromUnloadedSharedOrigin = Boolean(
      isSwitchingPortal && prevApp && prevApp.origin === app.origin && isSharedTargetOrigin && !clearedPreNav
    );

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
    if (returningFromOtherOriginToShared || startingFromUnloadedSharedOrigin) {
      await this._clearOriginStorageAndSetActive(cleanId);
      if (pendingOriginLocalStorage.length > 0 || startingFromUnloadedSharedOrigin) {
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
    const finalVideoFile = await finalizeVideoRecording(videoObj, this.outDir);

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
