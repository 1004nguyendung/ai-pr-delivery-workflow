/**
 * Real Environment & Process Orchestrator for Visual Verification.
 *
 * Enforces explicit real-target execution modes (never static mock HTML):
 *   1. `deployed`        — Direct access to deployed domain (staging/dev/prod)
 *   2. `fe-local-be-dev` — Frontend running locally on explicit port, pointed to deployed Dev BE
 *   3. `fullstack-local` — BOTH Frontend local AND Backend local running on explicit ports
 *                          (mandatory whenever a task/epic/bug touches FE + BE in parallel)
 */

import { spawn } from "node:child_process";
import http from "node:http";
import https from "node:https";

export const VALID_ENV_MODES = ["deployed", "fe-local-be-dev", "fullstack-local"];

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
  const u = new URL(rawUrl);
  return u.origin;
}

/**
 * Deterministic environment mode resolver based on changed stack & deployment state.
 */
export function recommendEnvMode({ feChanged, beChanged, beDeployed = false }) {
  if (feChanged && beChanged && !beDeployed) {
    return "fullstack-local";
  }
  if (feChanged && (!beChanged || beDeployed)) {
    return "fe-local-be-dev";
  }
  return "deployed";
}

/**
 * Validate environment configuration before launching browser or servers.
 */
export function validateEnvConfig(cfg) {
  const mode = cfg.envMode;
  if (!VALID_ENV_MODES.includes(mode)) {
    throw new Error(
      `Invalid --env-mode '${mode}'. Expected one of: ${VALID_ENV_MODES.join(", ")}.`
    );
  }

  if (mode === "deployed") {
    if (!cfg.feUrl) {
      throw new Error("Mode 'deployed' requires --url (or --fe-url) pointing to the target domain.");
    }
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
      throw new Error(
        `Mode 'fe-local-be-dev' requires --fe-url on localhost/127.0.0.1 with explicit port (got '${cfg.feUrl || ""}').`
      );
    }
    if (!cfg.beUrl) {
      throw new Error(
        "Mode 'fe-local-be-dev' requires --be-url pointing to the deployed Dev Backend server."
      );
    }
    if (isLocalUrl(cfg.beUrl)) {
      throw new Error(
        `Mode 'fe-local-be-dev' expects a deployed remote Dev BE URL, but got local '${cfg.beUrl}'. Use --env-mode fullstack-local instead.`
      );
    }
    return {
      envMode: mode,
      feUrl: cfg.feUrl,
      beUrl: cfg.beUrl,
      expectedApiOrigin: normalizeOrigin(cfg.beUrl),
    };
  }

  // fullstack-local
  if (!cfg.feUrl || !isLocalUrl(cfg.feUrl)) {
    throw new Error(
      `Mode 'fullstack-local' requires --fe-url on localhost/127.0.0.1 with explicit port (got '${cfg.feUrl || ""}').`
    );
  }
  if (!cfg.beUrl || !isLocalUrl(cfg.beUrl)) {
    throw new Error(
      `Mode 'fullstack-local' requires --be-url on localhost/127.0.0.1 with explicit port (got '${cfg.beUrl || ""}'). Parallel FE+BE tasks must verify against local Backend.`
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
    const req = lib.request(
      parsed,
      { method: "GET", timeout: timeoutMs },
      (res) => {
        res.resume();
        // Any HTTP response < 500 proves the server is alive (including 302/401 on auth-gated routes)
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 500,
          status: res.statusCode || 0,
          error: null,
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: `Timeout after ${timeoutMs}ms` });
    });
    req.on("error", (err) => {
      resolve({ ok: false, status: 0, error: err.message });
    });
    req.end();
  });
}

export async function waitForUrl(urlStr, { timeoutMs = 45000, intervalMs = 600, label = "service" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = { ok: false, status: 0, error: "not checked" };
  while (Date.now() < deadline) {
    lastResult = await probeHttp(urlStr, 3000);
    if (lastResult.ok) {
      return lastResult;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `${label} at ${urlStr} did not become ready within ${timeoutMs}ms (last: status=${lastResult.status}, err=${lastResult.error})`
  );
}

/**
 * Inspect recorded XHR/Fetch calls to verify Frontend actually called the expected Backend origin
 * and did NOT silently hit a wrong server (e.g. calling remote Dev BE during a fullstack-local test).
 */
export function auditNetworkOrigin(networkLog, { envMode, expectedApiOrigin, feOrigin }) {
  const apiCalls = networkLog.filter((entry) => entry.isApi);
  const wrongOriginCalls = [];
  const serverErrors = [];

  for (const call of apiCalls) {
    if (call.status >= 500) {
      serverErrors.push(call);
    }
    if (envMode === "fullstack-local" && expectedApiOrigin) {
      const allowedOrigins = new Set([expectedApiOrigin, feOrigin].filter(Boolean));
      if (!allowedOrigins.has(call.origin) && !isLocalUrl(call.origin)) {
        wrongOriginCalls.push(call);
      }
    }
  }

  return {
    totalApiCalls: apiCalls.length,
    expectedApiOrigin,
    wrongOriginCalls,
    serverErrors,
    originValid: wrongOriginCalls.length === 0,
  };
}

export class EnvOrchestrator {
  constructor(cfg) {
    this.rawCfg = cfg;
    this.validated = validateEnvConfig(cfg);
    this.children = [];
  }

  _spawnService(cmd, { cwd, env = {}, label }) {
    const child = spawn(cmd, {
      cwd: cwd || process.cwd(),
      env: { ...process.env, ...env },
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString().trim();
      if (text) process.stderr.write(`[${label}] ${text}\n`);
    });
    this.children.push({ child, label });
    return child;
  }

  async prepare() {
    const { envMode, feUrl, beUrl } = this.validated;
    const beHealthUrl = this.rawCfg.beHealthUrl || beUrl;
    const feHealthUrl = this.rawCfg.feHealthUrl || feUrl;

    // 1. Backend verification / startup
    if (envMode === "fullstack-local") {
      const probe = await probeHttp(beHealthUrl, 2000);
      if (!probe.ok) {
        if (!this.rawCfg.beCmd) {
          throw new Error(
            `[BLOCKED] Mode 'fullstack-local' requires Backend running at ${beHealthUrl}, but it is unreachable (${probe.error || `HTTP ${probe.status}`}). Start local Backend first or pass --be-cmd.`
          );
        }
        console.log(`[ENV] Starting local Backend (${beHealthUrl}): ${this.rawCfg.beCmd}`);
        this._spawnService(this.rawCfg.beCmd, {
          cwd: this.rawCfg.beCwd,
          label: "BE-LOCAL",
        });
        await waitForUrl(beHealthUrl, { timeoutMs: 60000, label: "Local Backend" });
      }
      console.log(`[ENV OK] Local Backend ready: ${beHealthUrl}`);
    } else if (envMode === "fe-local-be-dev") {
      const probe = await probeHttp(beHealthUrl, 5000);
      if (!probe.ok) {
        throw new Error(
          `[BLOCKED] Dev Backend server at ${beHealthUrl} is unreachable (${probe.error || `HTTP ${probe.status}`}). Check VPN/network or --be-url.`
        );
      }
      console.log(`[ENV OK] Deployed Dev Backend reachable: ${beHealthUrl} (HTTP ${probe.status})`);
    }

    // 2. Frontend verification / startup
    if (envMode === "fullstack-local" || envMode === "fe-local-be-dev") {
      const probe = await probeHttp(feHealthUrl, 2000);
      if (!probe.ok) {
        if (!this.rawCfg.feCmd) {
          throw new Error(
            `[BLOCKED] Mode '${envMode}' requires Frontend running locally at ${feHealthUrl} pointing to BE ${beUrl}, but it is unreachable (${probe.error || `HTTP ${probe.status}`}). Start local Frontend or pass --fe-cmd.`
          );
        }
        console.log(`[ENV] Starting local Frontend (${feHealthUrl} -> BE ${beUrl}): ${this.rawCfg.feCmd}`);
        this._spawnService(this.rawCfg.feCmd, {
          cwd: this.rawCfg.feCwd,
          env: {
            VERIFY_BACKEND_URL: beUrl,
            VITE_API_URL: process.env.VITE_API_URL || beUrl,
            NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || beUrl,
          },
          label: "FE-LOCAL",
        });
        await waitForUrl(feHealthUrl, { timeoutMs: 60000, label: "Local Frontend" });
      }
      console.log(`[ENV OK] Local Frontend ready: ${feHealthUrl}`);
    } else {
      const probe = await probeHttp(feHealthUrl, 5000);
      if (!probe.ok) {
        throw new Error(
          `[BLOCKED] Deployed target domain ${feHealthUrl} is unreachable (${probe.error || `HTTP ${probe.status}`}).`
        );
      }
      console.log(`[ENV OK] Deployed target reachable: ${feHealthUrl} (HTTP ${probe.status})`);
    }

    return this.validated;
  }

  async teardown() {
    for (const { child, label } of this.children.reverse()) {
      if (!child.killed) {
        try {
          child.kill("SIGTERM");
          console.log(`[ENV] Stopped managed process: ${label}`);
        } catch {
          // Process already exited
        }
      }
    }
    this.children = [];
  }
}
