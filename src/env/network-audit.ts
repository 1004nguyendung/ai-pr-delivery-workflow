/**
 * HTTP Probing, Readiness Polling & Live Network Origin Integrity Auditor.
 */

import type { ChildProcess } from "node:child_process";
import http from "node:http";
import https from "node:https";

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

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const STATIC_ASSET_PATH_RE =
  /\.(?:png|jpe?g|gif|webp|svg|ico|css|map|woff2?|ttf|eot|wasm|js|mjs|cjs|ts|tsx|jsx|html|txt|xml)$/i;
const STATIC_FE_FETCH_RE =
  /(?:^|\/)(?:locales?|i18n|translations?|assets|static|images|img|fonts|_next\/static|@vite|@fs|@id|node_modules)\/|manifest\.json$/i;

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
  envMode: string;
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

export function isLocalUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) || u.hostname.toLowerCase().endsWith(".local");
  } catch {
    return false;
  }
}

export function normalizeOrigin(rawUrl: string): string {
  return new URL(rawUrl).origin;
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

export function isStaticAssetFetch(pathname: string): boolean {
  const clean = String(pathname || "").split("?")[0];
  if (!clean) return false;
  if (STATIC_ASSET_PATH_RE.test(clean)) return true;
  if (clean.endsWith(".json") && STATIC_FE_FETCH_RE.test(clean)) return true;
  return /^\/(?:@vite|@fs|@id|_next\/static)\//.test(clean);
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
    getSpawnError,
  }: {
    timeoutMs?: number;
    intervalMs?: number;
    label?: string;
    child?: ChildProcess;
    getOutputTail?: () => string;
    getSpawnError?: () => Error | null;
  } = {}
): Promise<HttpProbeResult> {
  const deadline = Date.now() + timeoutMs;
  let last: HttpProbeResult = { ok: false, status: 0, error: "not checked" };
  while (Date.now() < deadline) {
    const spawnErr = getSpawnError?.();
    if (spawnErr) {
      throw new Error(`${label} failed to spawn before ${urlStr} became ready: ${spawnErr.message}`);
    }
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
