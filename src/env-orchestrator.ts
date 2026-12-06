/**
 * Real Environment & Process Orchestrator for Visual Verification.
 *
 * Enforces explicit real-target execution modes (never static mock HTML):
 *   1. `deployed`        — Direct access to live deployed domain
 *   2. `fe-local-be-dev` — Frontend running locally on explicit port -> Deployed Dev BE
 *   3. `fullstack-local` — BOTH Frontend local AND Backend local running on explicit ports
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { isLocalUrl, normalizeOrigin, probeHttp, waitForUrl } from "./env/network-audit.js";
import {
  allocateFreePort,
  extractUrlPort,
  inspectPortOwners,
  inspectWindowsProcessCommandLine,
  isCwdMatchingTarget,
  isPidInProcessGroup,
  isWindowsCommandLineMatchingCwd,
  reclaimOccupiedPort,
  replaceUrlPort,
} from "./env/port-guard.js";
import { canonicalPathSafe } from "./utils/fs-utils.js";
import { isProcessGroupAlive, terminateProcessGroupGracefully } from "./utils/process-utils.js";

export * from "./env/network-audit.js";
export * from "./env/port-guard.js";

export type EnvMode = "deployed" | "fe-local-be-dev" | "fullstack-local";
export type PortPolicy = "strict" | "ephemeral" | "replace";

export const VALID_ENV_MODES: readonly EnvMode[] = ["deployed", "fe-local-be-dev", "fullstack-local"];
export const VALID_PORT_POLICIES: readonly PortPolicy[] = ["strict", "ephemeral", "replace"];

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
  storageState?: string;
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
  const rawPolicy = String(cfg.portPolicy || "strict").toLowerCase() as PortPolicy;
  if (!VALID_PORT_POLICIES.includes(rawPolicy)) {
    throw new Error(`Invalid --port-policy '${cfg.portPolicy}'. Expected: ${VALID_PORT_POLICIES.join(", ")}.`);
  }

  const normalizedApps: EnvAppInput[] =
    Array.isArray(cfg.apps) && cfg.apps.length > 0
      ? cfg.apps
      : cfg.feUrl
        ? [{ id: "default", url: cfg.feUrl, healthUrl: cfg.feHealthUrl, cmd: cfg.feCmd, cwd: cfg.feCwd, storageState: cfg.storageState }]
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

interface ManagedChildEntry {
  child: ChildProcess;
  label: string;
  getTail: () => string;
  getSpawnError: () => Error | null;
}

export class EnvOrchestrator {
  public readonly rawCfg: EnvConfigInput;
  public readonly validated: ValidatedEnvConfig;
  private children: ManagedChildEntry[] = [];

  constructor(cfg: EnvConfigInput) {
    this.rawCfg = cfg;
    this.validated = validateEnvConfig(cfg);
  }

  _spawn(
    cmd: string,
    { cwd, env = {}, label }: { cwd?: string; env?: Record<string, string>; label: string }
  ): ChildProcess {
    const resolvedCwd = cwd || process.cwd();
    if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
      throw new Error(`[BLOCKED] Working directory for ${label} does not exist: '${resolvedCwd}'.`);
    }
    const child = spawn(cmd, {
      cwd: resolvedCwd,
      env: { ...process.env, ...env },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let outputTail = "";
    let spawnErr: Error | null = null;
    const recordTail = (chunk: Buffer): void => {
      outputTail = (outputTail + chunk.toString("utf-8")).slice(-2048);
    };
    child.on("error", (err) => {
      spawnErr = err;
      process.stderr.write(`[${label}] Spawn error: ${err.message}\n`);
    });
    child.stdout?.on("data", recordTail);
    child.stderr?.on("data", (c: Buffer) => {
      recordTail(c);
      const txt = c.toString().trim();
      if (txt) process.stderr.write(`[${label}] ${txt}\n`);
    });
    this.children.push({ child, label, getTail: () => outputTail, getSpawnError: () => spawnErr });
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
          getSpawnError: entry?.getSpawnError,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `${msg}\n(Hint: ephemeral mode requires your start command to bind $PORT, e.g. 'yarn dev --port $PORT --strictPort'.)`
        );
      }
      return { url: nextUrl, healthUrl: nextHealth };
    }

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
          await reclaimOccupiedPort(owners, expectedPort, label);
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
        await reclaimOccupiedPort(owners, expectedPort, label);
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
      getSpawnError: entry?.getSpawnError,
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
              ...(this.rawCfg.storageState ? { storageState: this.rawCfg.storageState } : {}),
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

    for (const { child, label } of active) {
      if (!isProcessGroupAlive(child)) continue;
      const { exitedGracefully } = await terminateProcessGroupGracefully(child, graceMs);
      if (!exitedGracefully) {
        console.log(`[ENV] Force-killed stubborn process group: ${label} (pid ${child.pid})`);
      } else {
        console.log(`[ENV] Stopped managed process group: ${label} (pid ${child.pid})`);
      }
    }
  }
}
