/**
 * Local Port Allocation, Ownership Inspection & Safe Reclamation Guard.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { canonicalPathSafe } from "../utils/fs-utils.js";

export interface PortOwnerInfo {
  pid: number;
  cwd: string | null;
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

export function inspectWindowsProcessCommandLine(pid: number): string | null {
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

export async function reclaimOccupiedPort(owners: PortOwnerInfo[], port: number, label: string): Promise<void> {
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
}
