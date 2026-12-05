/**
 * Real Environment & Process Orchestrator for Visual Verification.
 *
 * Enforces explicit real-target execution modes (never static mock HTML):
 *   1. `deployed`        — Direct access to live deployed domain
 *   2. `fe-local-be-dev` — Frontend running locally on explicit port -> Deployed Dev BE
 *   3. `fullstack-local` — BOTH Frontend local AND Backend local running on explicit ports
 */

import { spawn } from "node:child_process";
import http from "node:http";
import https from "node:https";

export const VALID_ENV_MODES = ["deployed", "fe-local-be-dev", "fullstack-local"];

export const DEFAULT_IGNORED_THIRD_PARTY_DOMAINS = [
  "api.iconify.design",
  "api.simplesvg.com",
  "api.unisvg.com",
  "google-analytics.com",
  "googletagmanager.com",
  "doubleclick.net",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "sentry.io",
  "posthog.com",
  "mixpanel.com",
  "segment.io",
  "amplitude.com",
  "hotjar.com",
  "intercom.io",
  "datadoghq.com",
  "cloudflareinsights.com",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
];

export function isThirdPartyTelemetryOrAsset(origin, extraIgnoredOrigins = []) {
  let host = "";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const extra of extraIgnoredOrigins) {
    if (!extra) continue;
    if (extra === origin || extra.toLowerCase() === host) return true;
  }
  return DEFAULT_IGNORED_THIRD_PARTY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function isLocalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (
      u.hostname === "localhost" ||
      u.hostname === "127.0.0.1" ||
      u.hostname === "::1" ||
      u.hostname.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function normalizeOrigin(rawUrl) {
  return new URL(rawUrl).origin;
}

export function recommendEnvMode({ feChanged, beChanged, beDeployed = false }) {
  if (feChanged && beChanged && !beDeployed) return "fullstack-local";
  if (feChanged && (!beChanged || beDeployed)) return "fe-local-be-dev";
  return "deployed";
}

export function validateEnvConfig(cfg) {
  const mode = cfg.envMode;
  if (!VALID_ENV_MODES.includes(mode)) {
    throw new Error(`Invalid --env-mode '${mode}'. Expected: ${VALID_ENV_MODES.join(", ")}.`);
  }

  if (mode === "deployed") {
    if (!cfg.feUrl) throw new Error("Mode 'deployed' requires --url pointing to the target domain.");
    const u = new URL(cfg.feUrl);
    if (!["http:", "https:"].includes(u.protocol)) {
      throw new Error(`Invalid target URL protocol '${u.protocol}'. Expected http:// or https://.`);
    }
    return {
      envMode: mode,
      feUrl: cfg.feUrl,
      beUrl: cfg.beUrl || u.origin,
      expectedApiOrigin: normalizeOrigin(cfg.beUrl || u.origin),
    };
  }

  if (mode === "fe-local-be-dev") {
    if (!cfg.feUrl || !isLocalUrl(cfg.feUrl)) {
      throw new Error(`Mode 'fe-local-be-dev' requires local --fe-url with explicit port (got '${cfg.feUrl || ""}').`);
    }
    if (!cfg.beUrl || isLocalUrl(cfg.beUrl)) {
      throw new Error(
        `Mode 'fe-local-be-dev' requires a remote deployed Dev --be-url (got '${cfg.beUrl || ""}'). Use --env-mode fullstack-local for local BE.`
      );
    }
    return {
      envMode: mode,
      feUrl: cfg.feUrl,
      beUrl: cfg.beUrl,
      expectedApiOrigin: normalizeOrigin(cfg.beUrl),
    };
  }

  if (!cfg.feUrl || !isLocalUrl(cfg.feUrl)) {
    throw new Error(`Mode 'fullstack-local' requires local --fe-url with explicit port (got '${cfg.feUrl || ""}').`);
  }
  if (!cfg.beUrl || !isLocalUrl(cfg.beUrl)) {
    throw new Error(
      `Mode 'fullstack-local' requires local --be-url with explicit port (got '${cfg.beUrl || ""}'). Parallel FE+BE tasks must verify against local Backend.`
    );
  }
  return {
    envMode: mode,
    feUrl: cfg.feUrl,
    beUrl: cfg.beUrl,
    expectedApiOrigin: normalizeOrigin(cfg.beUrl),
  };
}

export function probeHttp(urlStr, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      resolve({ ok: false, status: 0, error: err.message });
      return;
    }
    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(parsed, { method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 500, status: res.statusCode || 0, error: null });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: `Timeout after ${timeoutMs}ms` });
    });
    req.on("error", (err) => resolve({ ok: false, status: 0, error: err.message }));
    req.end();
  });
}

export async function waitForUrl(urlStr, { timeoutMs = 60000, intervalMs = 600, label = "service" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = { ok: false, status: 0, error: "not checked" };
  while (Date.now() < deadline) {
    last = await probeHttp(urlStr, 3000);
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`${label} at ${urlStr} not ready after ${timeoutMs}ms (${last.error || `HTTP ${last.status}`})`);
}

export function auditNetworkOrigin(
  networkLog,
  { envMode, expectedApiOrigin, feOrigin, requireApiCalls = false, ignoreOrigins = [] }
) {
  const allowed = new Set([expectedApiOrigin, feOrigin].filter(Boolean));
  const rawApiCalls = networkLog.filter((e) => e.isApi);
  const ignoredThirdPartyCalls = [];
  const apiCalls = [];

  for (const call of rawApiCalls) {
    if (!allowed.has(call.origin) && isThirdPartyTelemetryOrAsset(call.origin, ignoreOrigins)) {
      ignoredThirdPartyCalls.push(call);
    } else {
      apiCalls.push(call);
    }
  }

  const wrongOriginCalls = [];
  const serverErrors = [];

  for (const call of apiCalls) {
    if (call.status >= 500) serverErrors.push(call);
    if (envMode === "fullstack-local" && expectedApiOrigin) {
      if (!allowed.has(call.origin) && !isLocalUrl(call.origin)) {
        wrongOriginCalls.push(call);
      }
    } else if (envMode === "fe-local-be-dev" && expectedApiOrigin) {
      // In fe-local-be-dev, API calls must hit the configured Dev BE origin (or FE local proxy origin),
      // NOT an unintended local backend port or unrelated remote server.
      if (!allowed.has(call.origin)) {
        wrongOriginCalls.push(call);
      }
    }
  }

  const missingApiCalls = Boolean(requireApiCalls && apiCalls.length === 0);
  return {
    totalApiCalls: apiCalls.length,
    ignoredThirdPartyCount: ignoredThirdPartyCalls.length,
    expectedApiOrigin,
    wrongOriginCalls,
    serverErrors,
    missingApiCalls,
    originValid: wrongOriginCalls.length === 0 && !missingApiCalls,
  };
}

export class EnvOrchestrator {
  constructor(cfg) {
    this.rawCfg = cfg;
    this.validated = validateEnvConfig(cfg);
    this.children = [];
  }

  _spawn(cmd, { cwd, env = {}, label }) {
    // detached: true puts the shell and all grandchild processes (vite/gradle/java)
    // in a dedicated process group so teardown() kills the entire tree cleanly.
    const child = spawn(cmd, {
      cwd: cwd || process.cwd(),
      env: { ...process.env, ...env },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.on("data", (c) => {
      const txt = c.toString().trim();
      if (txt) process.stderr.write(`[${label}] ${txt}\n`);
    });
    this.children.push({ child, label });
    return child;
  }

  async prepare() {
    const { envMode, feUrl, beUrl } = this.validated;
    const beHealth = this.rawCfg.beHealthUrl || beUrl;
    const feHealth = this.rawCfg.feHealthUrl || feUrl;

    if (envMode === "fullstack-local") {
      const p = await probeHttp(beHealth, 2000);
      if (!p.ok) {
        if (!this.rawCfg.beCmd) {
          throw new Error(
            `[BLOCKED] Mode 'fullstack-local' requires Backend at ${beHealth} (${p.error || `HTTP ${p.status}`}). Start BE locally or pass --be-cmd.`
          );
        }
        console.log(`[PHASE] Starting local Backend (${beHealth})`);
        this._spawn(this.rawCfg.beCmd, { cwd: this.rawCfg.beCwd, label: "BE-LOCAL" });
        await waitForUrl(beHealth, { timeoutMs: 90000, label: "Local Backend" });
      }
      console.log(`[ENV OK] Local Backend ready: ${beHealth}`);
    } else if (envMode === "fe-local-be-dev") {
      const p = await probeHttp(beHealth, 5000);
      if (!p.ok) {
        throw new Error(`[BLOCKED] Dev Backend ${beHealth} unreachable (${p.error || `HTTP ${p.status}`}).`);
      }
      console.log(`[ENV OK] Dev Backend reachable: ${beHealth} (HTTP ${p.status})`);
    }

    if (envMode === "fullstack-local" || envMode === "fe-local-be-dev") {
      const p = await probeHttp(feHealth, 2000);
      if (!p.ok) {
        if (!this.rawCfg.feCmd) {
          throw new Error(
            `[BLOCKED] Mode '${envMode}' requires Frontend at ${feHealth} (${p.error || `HTTP ${p.status}`}). Start FE locally or pass --fe-cmd.`
          );
        }
        console.log(`[PHASE] Starting local Frontend (${feHealth} -> BE ${beUrl})`);
        this._spawn(this.rawCfg.feCmd, {
          cwd: this.rawCfg.feCwd,
          env: {
            VERIFY_BACKEND_URL: beUrl,
            VITE_API_URL: process.env.VITE_API_URL || beUrl,
            NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || beUrl,
          },
          label: "FE-LOCAL",
        });
        await waitForUrl(feHealth, { timeoutMs: 60000, label: "Local Frontend" });
      }
      console.log(`[ENV OK] Local Frontend ready: ${feHealth}`);
    } else {
      const p = await probeHttp(feHealth, 5000);
      if (!p.ok) {
        throw new Error(`[BLOCKED] Deployed domain ${feHealth} unreachable (${p.error || `HTTP ${p.status}`}).`);
      }
      console.log(`[ENV OK] Deployed target reachable: ${feHealth} (HTTP ${p.status})`);
    }

    return this.validated;
  }

  async teardown() {
    for (const { child, label } of this.children.reverse()) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      try {
        if (process.platform !== "win32" && child.pid) {
          // Kill the entire process group (-pid) so child servers (vite/java/node) never leak ports
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill("SIGTERM");
        }
        console.log(`[ENV] Stopped managed process group: ${label} (pid ${child.pid})`);
      } catch {
        // Process group already exited
      }
    }
    this.children = [];
  }
}
