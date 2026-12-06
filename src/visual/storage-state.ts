/**
 * Playwright StorageState Remapping (Ephemeral Ports / Loopback) & Login Progression Detection.
 */

import fs from "node:fs";
import path from "node:path";
import type { BrowserContextOptions } from "playwright-core";
import { isLocalUrl } from "../env/network-audit.js";

export type PlaywrightStorageStateData = Exclude<BrowserContextOptions["storageState"], string | undefined>;

export interface AuthStorageStateSnapshot {
  cookies?: Array<{ name: string; value: string; domain?: string; path?: string }>;
  origins?: Array<{ origin: string; localStorage?: Array<{ name: string; value: string }> }>;
}

const LOOPBACK_COOKIE_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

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

export function isLoginPageUrl(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl).pathname;
    return /(?:^|\/)(?:login|signin|sign-in|sessions|session)(?:\/|$)/i.test(pathname);
  } catch {
    return false;
  }
}

function serializeCookieMap(state: AuthStorageStateSnapshot): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of state.cookies || []) {
    map.set(`${c.domain || ""}|${c.path || ""}|${c.name}`, c.value);
  }
  return map;
}

function serializeLocalStorageMap(state: AuthStorageStateSnapshot): Map<string, string> {
  const map = new Map<string, string>();
  for (const o of state.origins || []) {
    for (const item of o.localStorage || []) {
      map.set(`${o.origin}|${item.name}`, item.value);
    }
  }
  return map;
}

function hasMapAdditionOrChange(baseline: Map<string, string>, current: Map<string, string>): boolean {
  for (const [k, v] of current.entries()) {
    if (!baseline.has(k) || baseline.get(k) !== v) return true;
  }
  return false;
}

export function hasAuthStateProgressed({
  baseline,
  current,
  baselineUrl,
  currentUrl,
}: {
  baseline: AuthStorageStateSnapshot;
  current: AuthStorageStateSnapshot;
  baselineUrl: string;
  currentUrl: string;
}): boolean {
  const curCookies = serializeCookieMap(current);
  const curStorage = serializeLocalStorageMap(current);
  if (curCookies.size === 0 && curStorage.size === 0) return false;

  const hasExplicitLoggedOutCookie = (current.cookies || []).some(
    (c) => c.name === "logged_in" && String(c.value || "").toLowerCase() === "no"
  );
  const hasUserSessionCookie = (current.cookies || []).some((c) => c.name === "user_session" && Boolean(c.value));
  if (hasExplicitLoggedOutCookie && !hasUserSessionCookie) return false;

  const baseCookies = serializeCookieMap(baseline);
  const baseStorage = serializeLocalStorageMap(baseline);
  const cookiesChanged = hasMapAdditionOrChange(baseCookies, curCookies);
  const storageChanged = hasMapAdditionOrChange(baseStorage, curStorage);

  if (isLoginPageUrl(currentUrl) && !storageChanged) return false;
  if (isLoginPageUrl(baselineUrl) && !isLoginPageUrl(currentUrl)) return true;
  return cookiesChanged || storageChanged;
}
