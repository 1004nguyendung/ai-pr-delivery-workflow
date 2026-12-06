/**
 * Real Environment & Process Orchestrator for Visual Verification.
 *
 * Enforces explicit real-target execution modes (never static mock HTML):
 *   1. `deployed`        — Direct access to live deployed domain
 *   2. `fe-local-be-dev` — Frontend running locally on explicit port -> Deployed Dev BE
 *   3. `fullstack-local` — BOTH Frontend local AND Backend local running on explicit ports
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export type EnvMode = "deployed" | "fe-local-be-dev" | "fullstack-local";
export type PortPolicy = "strict" | "ephemeral" | "replace";

export const VALID_ENV_MODES: readonly EnvMode[] = ["deployed", "fe-local-be-dev", "fullstack-local"];
export const VALID_PORT_POLICIES: readonly PortPolicy[] = ["strict", "ephemeral", "replace"];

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

export interface EnvAppInput {
  id: string;
  url: string;
  healthUrl?: string;
  cmd?: string;
  cwd?: string;
  storageState?: string;
}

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
  apps?: EnvAppInput[];
  portPolicy?: PortPolicy | string;
  allowForeignPort?: boolean;
}

export interface ValidatedEnvApp {
  id: string;
  url: string;
  origin: string;
  originalOrigin?: string;
  storageState?: string;
}

export interface ValidatedEnvConfig {
  envMode: EnvMode;
  portPolicy?: PortPolicy;
  feUrl: string;
  beUrl: string;
  expectedApiOrigin: string;
  feOrigins?: string[];
  apps?: Record<string, ValidatedEnvApp>;
}

export interface PortOwnerInfo {
  pid: number;
  cwd: string | null;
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
  feOrigins?: string[];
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

function canonicalPathSafe(p: string | undefined): string {
  if (!p) return "";
  const abs = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === "function" ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

export function extractUrlPort(rawUrl: string): number | null {
  try {
    const u = new URL(rawUrl);
    if (u.port) {
      const p = Number(u.port);
      return Number.isInteger(p) && p > 0 ? p : null;
    }
    return u.protocol === "https:" ? 443 : 80;
  } catch {
    return null;
  }
}

export function replaceUrlPort(rawUrl: string, newPort: number): string {
  const u = new URL(rawUrl);
  u.port = String(newPort);
  return u.toString().replace(/\/$/, rawUrl.endsWith("/") ? "/" : "");
}

export function allocateFreePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function inspectPortOwners(port: number): PortOwnerInfo[] {
  if (!Number.isInteger(port) || port <= 0) return [];
  if (process.platform === "win32") {
    try {
      const raw = execFileSync("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      });
      const pids = new Set<number>();
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("TCP")) continue;
        const parts = trimmed.split(/\s+/);
        if (parts.length < 5) continue;
        const localAddr = parts[1];
        const state = parts[3].toUpperCase();
        const pid = Number(parts[4]);
        if (state === "LISTENING" && localAddr.endsWith(`:${port}`) && Number.isInteger(pid) && pid > 0) {
          pids.add(pid);
        }
      }
      return [...pids].map((pid) => ({ pid, cwd: null }));
    } catch {
      return [];
    }
  }
  try {
    const raw = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    const pids = [
      ...new Set(
        raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith("p") && /^\d+$/.test(l.slice(1)))
          .map((l) => Number(l.slice(1)))
      ),
    ];
    return pids.map((pid) => {
      let cwd: string | null = null;
      if (process.platform === "linux") {
        try {
          cwd = canonicalPathSafe(fs.readlinkSync(`/proc/${pid}/cwd`));
        } catch {
          cwd = null;
        }
      } else {
        try {
          const cwdRaw = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 3000,
          });
          const nLine = cwdRaw.split(/\r?\n/).find((l) => l.startsWith("n"));
          if (nLine && nLine.length > 1) cwd = canonicalPathSafe(nLine.slice(1));
        } catch {
          cwd = null;
        }
      }
      return { pid, cwd };
    });
  } catch {
    return [];
  }
}

export function inspectPortOwner(port: number): PortOwnerInfo | null {
  return inspectPortOwners(port)[0] ?? null;
}

export function isPidInProcessGroup(pid: number, pgid: number): boolean {
  if (!Number.isInteger(pid) || !Number.isInteger(pgid) || pid <= 0 || pgid <= 0) return false;
  if (pid === pgid) return true;
  if (process.platform === "win32") return true;
  try {
    const out = execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return Number(out) === pgid;
  } catch {
    return false;
  }
}

export function isWindowsCommandLineMatchingCwd(
  commandLine: string | null | undefined,
  expectedCwd: string | undefined
): boolean {
  if (!commandLine || !expectedCwd) return false;
  const rawExpected = String(expectedCwd).trim();
  const isWinStylePath = /^[A-Za-z]:[\\/]/.test(rawExpected);
  const resolvedExpected =
    isWinStylePath && process.platform !== "win32" ? rawExpected : canonicalPathSafe(rawExpected);
  const normExpected = resolvedExpected.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!normExpected || normExpected.length <= 3) return false;
  const rootPath = isWinStylePath
    ? `${normExpected.slice(0, 2)}`
    : path.parse(resolvedExpected).root.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const homePath = canonicalPathSafe(os.homedir()).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (normExpected === rootPath || normExpected === homePath) return false;
  const normCmd = String(commandLine).replace(/\\/g, "/").toLowerCase();
  const escaped = normExpected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|["'\\s=])${escaped}(?:["'\\s/]|$)`).test(normCmd);
}

function inspectWindowsProcessCommandLine(pid: number): string | null {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }
    ).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function isCwdMatchingTarget(ownerCwd: string | null, expectedCwd: string | undefined): boolean {
  if (!expectedCwd) return true;
  if (!ownerCwd) return false;
  const canonOwner = canonicalPathSafe(ownerCwd);
  const canonExpected = canonicalPathSafe(expectedCwd);
  if (canonOwner === canonExpected) return true;
  const rootPath = path.parse(canonOwner).root;
  const homePath = canonicalPathSafe(os.homedir());
  if (canonOwner === rootPath || canonOwner === homePath) return false;
  if (canonExpected === rootPath || canonExpected === homePath) return false;
  return canonOwner.startsWith(canonExpected + path.sep) || canonExpected.startsWith(canonOwner + path.sep);
}

export function validateEnvConfig(cfg: EnvConfigInput): ValidatedEnvConfig {
  const mode = cfg.envMode as EnvMode;
  if (!VALID_ENV_MODES.includes(mode)) {
    throw new Error(`Invalid --env-mode '${cfg.envMode}'. Expected: ${VALID_ENV_MODES.join(", ")}.`);
  }
  const rawPolicy = String(cfg.portPolicy || "strict").toLowerCase() as PortPolicy;
  if (!VALID_PORT_POLICIES.includes(rawPolicy)) {
    throw new Error(`Invalid --port-policy '${cfg.portPolicy}'. Expected: ${VALID_PORT_POLICIES.join(", ")}.`);
  }

  const normalizedApps: EnvAppInput[] =
    Array.isArray(cfg.apps) && cfg.apps.length > 0
      ? cfg.apps
      : cfg.feUrl
        ? [{ id: "default", url: cfg.feUrl, healthUrl: cfg.feHealthUrl, cmd: cfg.feCmd, cwd: cfg.feCwd }]
        : [];

  if (normalizedApps.length === 0) {
    throw new Error(
      mode === "deployed"
        ? "Mode 'deployed' requires --url pointing to the target domain."
        : `Mode '${mode}' requires local --fe-url with explicit port (or --app <id>=<url>).`
    );
  }

  const appsMap: Record<string, ValidatedEnvApp> = {};
  const feOrigins: string[] = [];
  for (const app of normalizedApps) {
    const cleanId = String(app.id || "").trim().toLowerCase();
    if (!cleanId) throw new Error("Each configured app must have a non-empty id.");
    const parsedApp = assertHttpUrl(app.url, `--app ${cleanId}`);
    if ((mode === "fe-local-be-dev" || mode === "fullstack-local") && !isLocalUrl(app.url)) {
      throw new Error(`Mode '${mode}' requires local URL for app '${cleanId}' (got '${app.url}').`);
    }
    appsMap[cleanId] = {
      id: cleanId,
      url: app.url,
      origin: parsedApp.origin,
      originalOrigin: parsedApp.origin,
      ...(app.storageState ? { storageState: app.storageState } : {}),
    };
    if (!feOrigins.includes(parsedApp.origin)) feOrigins.push(parsedApp.origin);
  }

  const primaryFeUrl = normalizedApps[0].url;
  const primaryFeParsed = assertHttpUrl(primaryFeUrl, "--fe-url");

  if (mode === "deployed") {
    const beTarget = cfg.beUrl ? assertHttpUrl(cfg.beUrl, "--be-url") : primaryFeParsed;
    return {
      envMode: mode,
      portPolicy: rawPolicy,
      feUrl: primaryFeUrl,
      beUrl: cfg.beUrl || primaryFeParsed.origin,
      expectedApiOrigin: beTarget.origin,
      feOrigins,
      apps: appsMap,
    };
  }

  if (mode === "fe-local-be-dev") {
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
      portPolicy: rawPolicy,
      feUrl: primaryFeUrl,
      beUrl: cfg.beUrl,
      expectedApiOrigin: beParsed.origin,
      feOrigins,
      apps: appsMap,
    };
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
    portPolicy: rawPolicy,
    feUrl: primaryFeUrl,
    beUrl: cfg.beUrl,
    expectedApiOrigin: beParsed.origin,
    feOrigins,
    apps: appsMap,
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

const STATIC_ASSET_PATH_RE =
  /\.(?:png|jpe?g|gif|webp|svg|ico|css|map|woff2?|ttf|eot|wasm|js|mjs|cjs|ts|tsx|jsx|html|txt|xml)$/i;
const STATIC_FE_FETCH_RE =
  /(?:^|\/)(?:locales?|i18n|translations?|assets|static|images|img|fonts|_next\/static|@vite|@fs|@id|node_modules)\/|manifest\.json$/i;

export function isStaticAssetFetch(pathname: string): boolean {
  const clean = String(pathname || "").split("?")[0];
  if (!clean) return false;
  if (STATIC_ASSET_PATH_RE.test(clean)) return true;
  if (clean.endsWith(".json") && STATIC_FE_FETCH_RE.test(clean)) return true;
  return /^\/(?:@vite|@fs|@id|_next\/static)\//.test(clean);
}

export function auditNetworkOrigin(
  networkLog: NetworkLogEntry[],
  { envMode, expectedApiOrigin, feOrigin, feOrigins = [], requireApiCalls = false, ignoreOrigins = [] }: NetworkAuditOptions
): NetworkAuditResult {
  const allFeOrigins = [...new Set([feOrigin, ...feOrigins].filter((v): v is string => Boolean(v)))];
  const allowed = new Set([expectedApiOrigin, ...allFeOrigins].filter((v): v is string => Boolean(v)));
  const feOnlySet = new Set(allFeOrigins);
  const beOnlySet = new Set([expectedApiOrigin].filter((v): v is string => Boolean(v)));
  const rawApiCalls = networkLog.filter((e) => e.isApi);
  const ignoredThirdPartyCalls: NetworkLogEntry[] = [];
  const apiCalls: NetworkLogEntry[] = [];

  for (const call of rawApiCalls) {
    const isFeOnlyStatic =
      feOnlySet.size > 0 &&
      isOriginAllowed(call.origin, feOnlySet) &&
      (!expectedApiOrigin || !isOriginAllowed(call.origin, beOnlySet) || feOnlySet.has(expectedApiOrigin)) &&
      isStaticAssetFetch(call.pathname);
    if (isFeOnlyStatic) {
      ignoredThirdPartyCalls.push(call);
    } else if (!isOriginAllowed(call.origin, allowed) && isThirdPartyTelemetryOrAsset(call.origin, ignoreOrigins)) {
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

  private async _guardOrPrepareLocalPort({
    label,
    targetUrl,
    healthUrl,
    cmd,
    cwd,
    env,
    timeoutMs,
  }: {
    label: string;
    targetUrl: string;
    healthUrl: string;
    cmd?: string;
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs: number;
  }): Promise<{ url: string; healthUrl: string }> {
    const { portPolicy } = this.validated;
    const allowForeignPort = Boolean(this.rawCfg.allowForeignPort);

    if (portPolicy === "ephemeral") {
      if (!cmd) {
        throw new Error(
          `[BLOCKED] Port policy 'ephemeral' requires a start command for ${label} so it can bind an isolated free port.`
        );
      }
      const freePort = await allocateFreePort("127.0.0.1");
      const nextUrl = replaceUrlPort(targetUrl, freePort);
      const nextHealth = replaceUrlPort(healthUrl, freePort);
      console.log(`[PHASE] Starting isolated ${label} on ephemeral port ${freePort} (${nextHealth})`);
      const child = this._spawn(cmd, {
        cwd,
        env: { PORT: String(freePort), STRICT_PORT: "true", ...(env || {}) },
        label,
      });
      const entry = this.children[this.children.length - 1];
      try {
        await waitForUrl(nextHealth, {
          timeoutMs,
          label,
          child,
          getOutputTail: entry?.getTail,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `${msg}\n(Hint: ephemeral mode requires your start command to bind $PORT, e.g. 'yarn dev --port $PORT --strictPort'.)`
        );
      }
      return { url: nextUrl, healthUrl: nextHealth };
    }

    const reclaimOccupiedPort = async (owners: PortOwnerInfo[], port: number): Promise<void> => {
      const desc = owners.map((o) => `pid ${o.pid} (${o.cwd || "unknown"})`).join(", ");
      console.log(`[ENV] Replacing foreign process(es) on port ${port}: ${desc} for ${label}`);
      const terminateList = (targets: PortOwnerInfo[], force: boolean): void => {
        for (const o of targets) {
          try {
            if (process.platform === "win32") {
              execFileSync("taskkill", ["/PID", String(o.pid), "/T", ...(force ? ["/F"] : [])], {
                stdio: "ignore",
                timeout: 3000,
              });
            } else {
              process.kill(o.pid, force ? "SIGKILL" : "SIGTERM");
            }
          } catch {
            // already exited
          }
        }
      };
      terminateList(owners, false);
      const releaseDeadline = Date.now() + 2500;
      while (Date.now() < releaseDeadline) {
        if (inspectPortOwners(port).length === 0) break;
        await new Promise((r) => setTimeout(r, 120));
      }
      const remaining = inspectPortOwners(port);
      if (remaining.length > 0) {
        terminateList(remaining, true);
        const killDeadline = Date.now() + 1000;
        while (Date.now() < killDeadline) {
          if (inspectPortOwners(port).length === 0) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      const stubborn = inspectPortOwners(port);
      if (stubborn.length > 0) {
        throw new Error(
          `[BLOCKED] Failed to reclaim port ${port} for ${label} (still held by PID ${stubborn.map((s) => s.pid).join(", ")}). Stop it manually or use --port-policy ephemeral.`
        );
      }
    };

    const expectedPort = extractUrlPort(healthUrl) || extractUrlPort(targetUrl);
    const probe = await probeHttp(healthUrl, 2000);
    const owners = expectedPort ? inspectPortOwners(expectedPort) : [];
    const owner = owners[0] ?? null;
    if (probe.ok) {
      const foreignOwners = cwd
        ? owners.filter((o) => {
            if (isCwdMatchingTarget(o.cwd, cwd)) return false;
            if (process.platform === "win32" && o.cwd === null) {
              const cmdLine = inspectWindowsProcessCommandLine(o.pid);
              if (isWindowsCommandLineMatchingCwd(cmdLine, cwd)) return false;
            }
            return true;
          })
        : [];
      if (foreignOwners.length > 0 && expectedPort) {
        if (portPolicy === "replace") {
          await reclaimOccupiedPort(owners, expectedPort);
        } else if (!allowForeignPort) {
          const f = foreignOwners[0];
          const winHint =
            process.platform === "win32" && f.cwd === null
              ? " (Windows netstat cannot read process working directories; pass --allow-foreign-port to reuse a manually started server, or use --port-policy ephemeral/replace.)"
              : " Stop that process, use --port-policy ephemeral for parallel sub-agents, or pass --allow-foreign-port.";
          throw new Error(
            `[BLOCKED] Port ${expectedPort} for ${label} is occupied by PID ${f.pid} running from '${f.cwd || "unknown"}' (expected '${canonicalPathSafe(cwd)}').${winHint}`
          );
        } else {
          console.log(`[ENV OK] ${label} ready: ${healthUrl} (foreign pid ${foreignOwners[0].pid} allowed via --allow-foreign-port)`);
          return { url: targetUrl, healthUrl };
        }
      } else {
        console.log(`[ENV OK] ${label} ready: ${healthUrl}${owner ? ` (pid ${owner.pid} verified)` : ""}`);
        return { url: targetUrl, healthUrl };
      }
    } else if (owners.length > 0 && expectedPort) {
      if (portPolicy === "replace") {
        await reclaimOccupiedPort(owners, expectedPort);
      } else if (!allowForeignPort) {
        throw new Error(
          `[BLOCKED] Port ${expectedPort} for ${label} is already occupied by PID ${owner!.pid} running from '${owner!.cwd || "unknown"}' and health probe failed (${probe.error || `HTTP ${probe.status}`}). Stop that process, use --port-policy ephemeral, or --port-policy replace.`
        );
      }
    }

    if (!cmd) {
      throw new Error(
        `[BLOCKED] Mode '${this.validated.envMode}' requires ${label} at ${healthUrl} (${probe.error || `HTTP ${probe.status}`}). Start it locally or configure start command.`
      );
    }

    console.log(`[PHASE] Starting ${label} (${healthUrl})`);
    const child = this._spawn(cmd, {
      cwd,
      env: {
        ...(expectedPort ? { PORT: String(expectedPort) } : {}),
        STRICT_PORT: "true",
        ...(env || {}),
      },
      label,
    });
    const entry = this.children[this.children.length - 1];
    await waitForUrl(healthUrl, {
      timeoutMs,
      label,
      child,
      getOutputTail: entry?.getTail,
    });
    if (expectedPort && child.pid && process.platform !== "win32") {
      const postOwners = inspectPortOwners(expectedPort);
      const foreignPost = postOwners.find(
        (po) => !isPidInProcessGroup(po.pid, child.pid!) && Boolean(cwd) && !isCwdMatchingTarget(po.cwd, cwd)
      );
      if (foreignPost) {
        throw new Error(
          `[BLOCKED] Spawned ${label} did not claim port ${expectedPort} (port is held by foreign PID ${foreignPost.pid} in '${foreignPost.cwd || "unknown"}'). Use '--strictPort' so the dev server never silently shifts ports.`
        );
      }
    }
    console.log(`[ENV OK] ${label} ready: ${healthUrl}`);
    return { url: targetUrl, healthUrl };
  }

  async prepare(): Promise<ValidatedEnvConfig> {
    try {
      return await this._prepareInternal();
    } catch (err) {
      await this.teardown();
      throw err;
    }
  }

  private async _prepareInternal(): Promise<ValidatedEnvConfig> {
    const { envMode } = this.validated;
    let beUrl = this.validated.beUrl;
    const rawBeHealth = this.rawCfg.beHealthUrl || beUrl;

    if (envMode === "fullstack-local") {
      const bePrepared = await this._guardOrPrepareLocalPort({
        label: "Local Backend",
        targetUrl: beUrl,
        healthUrl: rawBeHealth,
        cmd: this.rawCfg.beCmd,
        cwd: this.rawCfg.beCwd,
        timeoutMs: 90000,
      });
      beUrl = bePrepared.url;
    } else if (envMode === "fe-local-be-dev") {
      const p = await probeHttp(rawBeHealth, 5000);
      if (!p.ok) {
        throw new Error(`[BLOCKED] Dev Backend ${rawBeHealth} unreachable (${p.error || `HTTP ${p.status}`}).`);
      }
      console.log(`[ENV OK] Dev Backend reachable: ${rawBeHealth} (HTTP ${p.status})`);
    }

    const appInputs: EnvAppInput[] =
      Array.isArray(this.rawCfg.apps) && this.rawCfg.apps.length > 0
        ? this.rawCfg.apps
        : [
            {
              id: "default",
              url: this.validated.feUrl,
              healthUrl: this.rawCfg.feHealthUrl,
              cmd: this.rawCfg.feCmd,
              cwd: this.rawCfg.feCwd,
            },
          ];

    const resolvedApps: Record<string, ValidatedEnvApp> = {};
    const feOrigins: string[] = [];

    for (const app of appInputs) {
      const cleanId = app.id.trim().toLowerCase();
      const appHealth = app.healthUrl || app.url;
      let finalUrl = app.url;

      if (envMode === "fullstack-local" || envMode === "fe-local-be-dev") {
        const forceLocalApi = envMode === "fullstack-local";
        const fePrepared = await this._guardOrPrepareLocalPort({
          label: cleanId === "default" ? "Local Frontend" : `Local App (${cleanId})`,
          targetUrl: app.url,
          healthUrl: appHealth,
          cmd: app.cmd,
          cwd: app.cwd,
          env: {
            VERIFY_BACKEND_URL: beUrl,
            VITE_API_URL: forceLocalApi ? beUrl : process.env.VITE_API_URL || beUrl,
            NEXT_PUBLIC_API_URL: forceLocalApi ? beUrl : process.env.NEXT_PUBLIC_API_URL || beUrl,
            REACT_APP_API_URL: forceLocalApi ? beUrl : process.env.REACT_APP_API_URL || beUrl,
            NUXT_PUBLIC_API_BASE: forceLocalApi ? beUrl : process.env.NUXT_PUBLIC_API_BASE || beUrl,
          },
          timeoutMs: 60000,
        });
        finalUrl = fePrepared.url;
      } else {
        const p = await probeHttp(appHealth, 5000);
        if (!p.ok) {
          throw new Error(`[BLOCKED] Deployed target ${appHealth} unreachable (${p.error || `HTTP ${p.status}`}).`);
        }
        console.log(`[ENV OK] Deployed target reachable: ${appHealth} (HTTP ${p.status})`);
      }

      const origin = normalizeOrigin(finalUrl);
      const originalOrigin = normalizeOrigin(app.url);
      resolvedApps[cleanId] = {
        id: cleanId,
        url: finalUrl,
        origin,
        originalOrigin,
        ...(app.storageState ? { storageState: app.storageState } : {}),
      };
      if (!feOrigins.includes(origin)) feOrigins.push(origin);
    }

    const firstId = appInputs[0].id.trim().toLowerCase();
    const finalFeUrl = resolvedApps[firstId].url;
    const expectedApiOrigin = normalizeOrigin(beUrl);

    return {
      envMode,
      portPolicy: this.validated.portPolicy,
      feUrl: finalFeUrl,
      beUrl,
      expectedApiOrigin,
      feOrigins,
      apps: resolvedApps,
    };
  }

  async teardown(graceMs = 2000): Promise<void> {
    const active = [...this.children].reverse();
    this.children = [];

    const sendSignal = (child: ChildProcess, signal: NodeJS.Signals): void => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, signal);
        } else if (process.platform === "win32" && child.pid) {
          // On Windows, child.kill("SIGTERM") terminates cmd.exe immediately and orphans
          // grandchild servers; always tree-kill via taskkill /T /F so no ports leak.
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            timeout: 5000,
          });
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
