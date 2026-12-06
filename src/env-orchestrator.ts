/**
 * Real Environment & Process Orchestrator for Visual Verification.
 *
 * Enforces explicit real-target execution modes (never static mock HTML):
 *   1. `deployed`        — Direct access to live deployed domain
 *   2. `fe-local-be-dev` — Frontend running locally on explicit port -> Deployed Dev BE
 *   3. `fullstack-local` — BOTH Frontend local AND Backend local running on explicit ports
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import https from "node:https";

export type EnvMode = "deployed" | "fe-local-be-dev" | "fullstack-local";

export const VALID_ENV_MODES: readonly EnvMode[] = ["deployed", "fe-local-be-dev", "fullstack-local"];

export const DEFAULT_IGNORED_THIRD_PARTY_DOMAINS: readonly string[] = [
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

export interface EnvConfigInput {
  envMode: string;
  feUrl?: string;
  beUrl?: string;
  feHealthUrl?: string;
  beHealthUrl?: string;
  feCmd?: string;
  feCwd?: string;
  beCmd?: string;
  beCwd?: string;
}

export interface ValidatedEnvConfig {
  envMode: EnvMode;
  feUrl: string;
  beUrl: string;
  expectedApiOrigin: string;
}

export interface HttpProbeResult {
  ok: boolean;
  status: number;
  error: string | null;
}

export interface NetworkLogEntry {
  method: string;
  origin: string;
  pathname: string;
  resourceType?: string;
  isApi: boolean;
  status: number;
}

export interface NetworkAuditOptions {
  envMode: EnvMode | string;
  expectedApiOrigin: string | null;
  feOrigin?: string | null;
  requireApiCalls?: boolean;
  ignoreOrigins?: string[];
}

export interface NetworkAuditResult {
  totalApiCalls: number;
  ignoredThirdPartyCount: number;
  expectedApiOrigin: string | null;
  wrongOriginCalls: NetworkLogEntry[];
  serverErrors: NetworkLogEntry[];
  missingApiCalls: boolean;
  originValid: boolean;
}

export function isThirdPartyTelemetryOrAsset(origin: string, extraIgnoredOrigins: string[] = []): boolean {
  let host = "";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const rawExtra of extraIgnoredOrigins) {
    const extra = String(rawExtra || "").trim();
    if (!extra) continue;
    if (extra === origin) return true;
    let extraHost = extra.toLowerCase();
    if (extraHost.includes("://")) {
      try {
        const parsed = new URL(extraHost);
        if (parsed.origin === origin) return true;
        extraHost = parsed.hostname.toLowerCase();
      } catch {
        continue;
      }
    }
    if (host === extraHost || host.endsWith(`.${extraHost}`)) return true;
  }
  return DEFAULT_IGNORED_THIRD_PARTY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLocalUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) || u.hostname.toLowerCase().endsWith(".local");
  } catch {
    return false;
  }
}

function isOriginAllowed(origin: string, allowedOrigins: Set<string>): boolean {
  if (allowedOrigins.has(origin)) return true;
  try {
    const target = new URL(origin);
    if (!LOOPBACK_HOSTS.has(target.hostname.toLowerCase())) return false;
    for (const candidate of allowedOrigins) {
      const c = new URL(candidate);
      if (
        LOOPBACK_HOSTS.has(c.hostname.toLowerCase()) &&
        c.protocol === target.protocol &&
        c.port === target.port
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function normalizeOrigin(rawUrl: string): string {
  return new URL(rawUrl).origin;
}

export function recommendEnvMode({
  feChanged,
  beChanged,
  beDeployed = false,
}: {
  feChanged: boolean;
  beChanged: boolean;
  beDeployed?: boolean;
}): EnvMode {
  if (feChanged && beChanged && !beDeployed) return "fullstack-local";
  if (feChanged && (!beChanged || beDeployed)) return "fe-local-be-dev";
  return "deployed";
}

function assertHttpUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} '${rawUrl}'. Expected a valid http:// or https:// URL.`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`Invalid ${label} protocol '${parsed.protocol}'. Expected http:// or https://.`);
  }
  return parsed;
}

export function validateEnvConfig(cfg: EnvConfigInput): ValidatedEnvConfig {
  const mode = cfg.envMode as EnvMode;
  if (!VALID_ENV_MODES.includes(mode)) {
    throw new Error(`Invalid --env-mode '${cfg.envMode}'. Expected: ${VALID_ENV_MODES.join(", ")}.`);
  }

  if (mode === "deployed") {
    if (!cfg.feUrl) throw new Error("Mode 'deployed' requires --url pointing to the target domain.");
    const u = assertHttpUrl(cfg.feUrl, "--url");
    const beTarget = cfg.beUrl ? assertHttpUrl(cfg.beUrl, "--be-url") : u;
    return {
      envMode: mode,
      feUrl: cfg.feUrl,
      beUrl: cfg.beUrl || u.origin,
      expectedApiOrigin: beTarget.origin,
    };
  }

  if (mode === "fe-local-be-dev") {
    if (!cfg.feUrl) {
      throw new Error("Mode 'fe-local-be-dev' requires local --fe-url with explicit port.");
    }
    assertHttpUrl(cfg.feUrl, "--fe-url");
    if (!isLocalUrl(cfg.feUrl)) {
      throw new Error(`Mode 'fe-local-be-dev' requires local --fe-url with explicit port (got '${cfg.feUrl}').`);
    }
    if (!cfg.beUrl) {
      throw new Error("Mode 'fe-local-be-dev' requires a remote deployed Dev --be-url.");
    }
    const beParsed = assertHttpUrl(cfg.beUrl, "--be-url");
    if (isLocalUrl(cfg.beUrl)) {
      throw new Error(
        `Mode 'fe-local-be-dev' requires a remote deployed Dev --be-url (got '${cfg.beUrl}'). Use --env-mode fullstack-local for local BE.`
      );
    }
    return {
      envMode: mode,
      feUrl: cfg.feUrl,
      beUrl: cfg.beUrl,
      expectedApiOrigin: beParsed.origin,
    };
  }

  if (!cfg.feUrl) {
    throw new Error("Mode 'fullstack-local' requires local --fe-url with explicit port.");
  }
  assertHttpUrl(cfg.feUrl, "--fe-url");
  if (!isLocalUrl(cfg.feUrl)) {
    throw new Error(`Mode 'fullstack-local' requires local --fe-url with explicit port (got '${cfg.feUrl}').`);
  }
  if (!cfg.beUrl) {
    throw new Error("Mode 'fullstack-local' requires local --be-url with explicit port.");
  }
  const beParsed = assertHttpUrl(cfg.beUrl, "--be-url");
  if (!isLocalUrl(cfg.beUrl)) {
    throw new Error(
      `Mode 'fullstack-local' requires local --be-url with explicit port (got '${cfg.beUrl}'). Parallel FE+BE tasks must verify against local Backend.`
    );
  }
  return {
    envMode: mode,
    feUrl: cfg.feUrl,
    beUrl: cfg.beUrl,
    expectedApiOrigin: beParsed.origin,
  };
}

export function probeHttp(urlStr: string, timeoutMs = 4000): Promise<HttpProbeResult> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      resolve({ ok: false, status: 0, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(parsed, { method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      const status = res.statusCode || 0;
      resolve({ ok: status >= 200 && status < 500, status, error: null });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: `Timeout after ${timeoutMs}ms` });
    });
    req.on("error", (err) => resolve({ ok: false, status: 0, error: err.message }));
    req.end();
  });
}

export async function waitForUrl(
  urlStr: string,
  {
    timeoutMs = 60000,
    intervalMs = 600,
    label = "service",
    child,
    getOutputTail,
  }: {
    timeoutMs?: number;
    intervalMs?: number;
    label?: string;
    child?: ChildProcess;
    getOutputTail?: () => string;
  } = {}
): Promise<HttpProbeResult> {
  const deadline = Date.now() + timeoutMs;
  let last: HttpProbeResult = { ok: false, status: 0, error: "not checked" };
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const tail = getOutputTail ? getOutputTail().trim() : "";
      throw new Error(
        `${label} exited early (code=${child.exitCode ?? "null"}, signal=${child.signalCode ?? "none"}) before ${urlStr} became ready.${
          tail ? `\nLast output:\n${tail}` : ""
        }`
      );
    }
    last = await probeHttp(urlStr, 3000);
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const tail = getOutputTail ? getOutputTail().trim() : "";
  throw new Error(
    `${label} at ${urlStr} not ready after ${timeoutMs}ms (${last.error || `HTTP ${last.status}`})${
      tail ? `\nLast output:\n${tail}` : ""
    }`
  );
}

export function auditNetworkOrigin(
  networkLog: NetworkLogEntry[],
  { envMode, expectedApiOrigin, feOrigin, requireApiCalls = false, ignoreOrigins = [] }: NetworkAuditOptions
): NetworkAuditResult {
  const allowed = new Set([expectedApiOrigin, feOrigin].filter((v): v is string => Boolean(v)));
  const rawApiCalls = networkLog.filter((e) => e.isApi);
  const ignoredThirdPartyCalls: NetworkLogEntry[] = [];
  const apiCalls: NetworkLogEntry[] = [];

  for (const call of rawApiCalls) {
    if (!isOriginAllowed(call.origin, allowed) && isThirdPartyTelemetryOrAsset(call.origin, ignoreOrigins)) {
      ignoredThirdPartyCalls.push(call);
    } else {
      apiCalls.push(call);
    }
  }

  const wrongOriginCalls: NetworkLogEntry[] = [];
  const serverErrors: NetworkLogEntry[] = [];

  for (const call of apiCalls) {
    if (call.status >= 500) serverErrors.push(call);
    if (
      expectedApiOrigin &&
      (envMode === "fullstack-local" || envMode === "fe-local-be-dev" || envMode === "deployed")
    ) {
      if (!isOriginAllowed(call.origin, allowed)) {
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
  public readonly rawCfg: EnvConfigInput;
  public readonly validated: ValidatedEnvConfig;
  private children: Array<{ child: ChildProcess; label: string; getTail: () => string }> = [];

  constructor(cfg: EnvConfigInput) {
    this.rawCfg = cfg;
    this.validated = validateEnvConfig(cfg);
  }

  _spawn(
    cmd: string,
    { cwd, env = {}, label }: { cwd?: string; env?: Record<string, string>; label: string }
  ): ChildProcess {
    const child = spawn(cmd, {
      cwd: cwd || process.cwd(),
      env: { ...process.env, ...env },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let outputTail = "";
    const recordTail = (chunk: Buffer): void => {
      outputTail = (outputTail + chunk.toString("utf-8")).slice(-2048);
    };
    child.stdout?.on("data", recordTail);
    child.stderr?.on("data", (c: Buffer) => {
      recordTail(c);
      const txt = c.toString().trim();
      if (txt) process.stderr.write(`[${label}] ${txt}\n`);
    });
    this.children.push({ child, label, getTail: () => outputTail });
    return child;
  }

  async prepare(): Promise<ValidatedEnvConfig> {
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
        const beChild = this._spawn(this.rawCfg.beCmd, { cwd: this.rawCfg.beCwd, label: "BE-LOCAL" });
        const beEntry = this.children[this.children.length - 1];
        await waitForUrl(beHealth, {
          timeoutMs: 90000,
          label: "Local Backend",
          child: beChild,
          getOutputTail: beEntry?.getTail,
        });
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
        const forceLocalApi = envMode === "fullstack-local";
        const feChild = this._spawn(this.rawCfg.feCmd, {
          cwd: this.rawCfg.feCwd,
          env: {
            VERIFY_BACKEND_URL: beUrl,
            VITE_API_URL: forceLocalApi ? beUrl : process.env.VITE_API_URL || beUrl,
            NEXT_PUBLIC_API_URL: forceLocalApi ? beUrl : process.env.NEXT_PUBLIC_API_URL || beUrl,
            REACT_APP_API_URL: forceLocalApi ? beUrl : process.env.REACT_APP_API_URL || beUrl,
            NUXT_PUBLIC_API_BASE: forceLocalApi ? beUrl : process.env.NUXT_PUBLIC_API_BASE || beUrl,
          },
          label: "FE-LOCAL",
        });
        const feEntry = this.children[this.children.length - 1];
        await waitForUrl(feHealth, {
          timeoutMs: 60000,
          label: "Local Frontend",
          child: feChild,
          getOutputTail: feEntry?.getTail,
        });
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

  async teardown(graceMs = 2000): Promise<void> {
    const active = [...this.children].reverse();
    this.children = [];

    const sendSignal = (child: ChildProcess, signal: NodeJS.Signals): void => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, signal);
        } else if (process.platform === "win32" && child.pid && signal === "SIGKILL") {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } else {
          child.kill(signal);
        }
      } catch {
        // Process group already exited
      }
    };

    const isGroupAlive = (child: ChildProcess): boolean => {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, 0);
          return true;
        } catch (err) {
          return (err as NodeJS.ErrnoException)?.code === "EPERM";
        }
      }
      return child.exitCode === null && child.signalCode === null;
    };

    const waitForExit = (child: ChildProcess, timeoutMs: number): Promise<boolean> => {
      if (!isGroupAlive(child)) return Promise.resolve(true);
      return new Promise((resolve) => {
        let settled = false;
        const finish = (ok: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearInterval(poll);
          child.off("close", onClose);
          resolve(ok);
        };
        const onClose = (): void => {
          if (!isGroupAlive(child)) finish(true);
        };
        const poll = setInterval(() => {
          if (!isGroupAlive(child)) finish(true);
        }, 50);
        poll.unref();
        const timer = setTimeout(() => finish(!isGroupAlive(child)), timeoutMs);
        child.once("close", onClose);
      });
    };

    for (const { child, label } of active) {
      if (!isGroupAlive(child)) continue;
      sendSignal(child, "SIGTERM");
      const exited = await waitForExit(child, graceMs);
      if (!exited) {
        sendSignal(child, "SIGKILL");
        await waitForExit(child, 500);
        console.log(`[ENV] Force-killed stubborn process group: ${label} (pid ${child.pid})`);
      } else {
        console.log(`[ENV] Stopped managed process group: ${label} (pid ${child.pid})`);
      }
    }
  }
}
