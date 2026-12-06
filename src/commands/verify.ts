/**
 * CLI handler for `pr-delivery verify` (real-environment multi-app visual verification).
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright-core";
import {
  defaultEvidenceRoot,
  getActiveProfile,
  loadConfig,
  resolveProfileApp,
  resolveProfileApps,
} from "../console/config-store.js";
import {
  EnvOrchestrator,
  type EnvAppInput,
  type ValidatedEnvConfig,
} from "../env-orchestrator.js";
import { expandHomePath } from "../utils/fs-utils.js";
import { launchBrowser, loadRemappedStorageState, VisualVerifyDriver } from "../visual-driver.js";
import { emitAutoLog, emitFailureAutoLog, parseCsvOrigins, type CliFlags } from "./types.js";

interface VerifyScriptModule {
  title?: string;
  run: (page: Page, driver: VisualVerifyDriver, env: ValidatedEnvConfig) => Promise<void>;
}

function parseAppSpecs(rawSpecs: string[] | undefined): EnvAppInput[] {
  const out: EnvAppInput[] = [];
  for (const item of rawSpecs || []) {
    const idx = item.indexOf("=");
    if (idx <= 0 || idx === item.length - 1) {
      throw new Error(`Invalid --app '${item}'. Expected '<appId>=<http(s)://url>' (e.g. --app admin=http://localhost:5175).`);
    }
    const id = item.slice(0, idx).trim().toLowerCase();
    const url = item.slice(idx + 1).trim();
    out.push({ id, url });
  }
  return out;
}

export async function cmdVerify(positional: string[], flags: CliFlags): Promise<void> {
  const scriptPath = positional[0] ? expandHomePath(positional[0]) : "";
  if (!scriptPath) throw new Error("Usage: pr-delivery verify <script.mjs> --env-mode <mode> ...");
  const absScript = path.resolve(scriptPath);
  if (!fs.existsSync(absScript)) throw new Error(`Verify script not found: ${absScript}`);

  const envMode = flags["env-mode"];
  if (!envMode) throw new Error("--env-mode is required (deployed | fe-local-be-dev | fullstack-local).");

  let cfg: ReturnType<typeof loadConfig> | null = null;
  try {
    cfg = loadConfig();
  } catch {
    cfg = null;
  }
  let activeProfile: ReturnType<typeof getActiveProfile> | null = null;
  if (cfg) {
    if (flags.profile) {
      const matched = cfg.profiles.find((p) => p.id === flags.profile);
      if (!matched) {
        const available = cfg.profiles.map((p) => p.id).join(", ") || "(none)";
        throw new Error(`[BLOCKED] Profile '${flags.profile}' not found in config (available: ${available}).`);
      }
      activeProfile = matched;
    } else {
      activeProfile = getActiveProfile(cfg);
    }
  }

  const explicitAppSpecs = parseAppSpecs(flags.app);
  const explicitById = new Map(explicitAppSpecs.map((s) => [s.id, s]));
  const requestedAppIds = [...new Set(parseCsvOrigins(flags.apps).map((s) => s.toLowerCase()))];
  const resolvedAppInputs: EnvAppInput[] = [];

  if (requestedAppIds.length > 0) {
    if (!activeProfile) {
      throw new Error("--apps requires a configured workspace profile in ~/.pr-delivery-config.json.");
    }
    for (const appId of requestedAppIds) {
      const appCfg = resolveProfileApp(activeProfile, appId);
      const override = explicitById.get(appCfg.id.toLowerCase());
      const effectiveUrl = override?.url || appCfg.url;
      if (!effectiveUrl) {
        throw new Error(
          `[BLOCKED] App '${appCfg.id}' in workspace '${activeProfile.name}' has no URL configured. Set its URL in Apps & Environments.`
        );
      }
      resolvedAppInputs.push({
        id: appCfg.id,
        url: effectiveUrl,
        healthUrl: override ? undefined : appCfg.healthUrl || undefined,
        cmd: appCfg.cmd || undefined,
        cwd: appCfg.cwd || undefined,
        storageState: appCfg.storageState || undefined,
      });
      explicitById.delete(appCfg.id.toLowerCase());
    }
  }
  if (explicitById.size > 0) {
    for (const spec of explicitById.values()) {
      const profileMatch = activeProfile
        ? resolveProfileApps(activeProfile).find((a) => a.id.toLowerCase() === spec.id)
        : undefined;
      resolvedAppInputs.push({
        id: spec.id,
        url: spec.url,
        healthUrl: undefined,
        cmd: profileMatch?.cmd || undefined,
        cwd: profileMatch?.cwd || undefined,
        storageState: profileMatch?.storageState || undefined,
      });
    }
  }

  const explicitStorageState = expandHomePath(flags["storage-state"]);
  if (explicitStorageState && resolvedAppInputs.length > 0) {
    resolvedAppInputs[0] = { ...resolvedAppInputs[0], storageState: explicitStorageState };
  }

  const inheritProfileBackend = requestedAppIds.length > 0 || Boolean(flags.profile);
  const effectiveBeUrl = flags["be-url"] || (inheritProfileBackend ? activeProfile?.beUrl : undefined);
  const effectiveBeHealthUrl = flags["be-health-url"] || (inheritProfileBackend ? activeProfile?.beHealthUrl : undefined);
  const effectiveBeCmd = flags["be-cmd"] || (inheritProfileBackend ? activeProfile?.beCmd : undefined);
  const effectiveBeCwd = flags["be-cwd"]
    ? expandHomePath(flags["be-cwd"])
    : inheritProfileBackend
      ? activeProfile?.beCwd || undefined
      : undefined;

  const orchestrator = new EnvOrchestrator({
    envMode,
    feUrl: flags["fe-url"] || flags.url,
    beUrl: effectiveBeUrl,
    feHealthUrl: flags["fe-health-url"],
    beHealthUrl: effectiveBeHealthUrl,
    feCmd: flags["fe-cmd"],
    feCwd: flags["fe-cwd"] ? expandHomePath(flags["fe-cwd"]) : undefined,
    beCmd: effectiveBeCmd,
    beCwd: effectiveBeCwd,
    ...(explicitStorageState ? { storageState: explicitStorageState } : {}),
    ...(resolvedAppInputs.length > 0 ? { apps: resolvedAppInputs } : {}),
    portPolicy: flags["port-policy"] || (inheritProfileBackend ? activeProfile?.portPolicy : undefined) || "strict",
    allowForeignPort: Boolean(flags["allow-foreign-port"]),
  });

  const evidenceRoot = cfg?.evidenceRoot || defaultEvidenceRoot();
  let profileIgnoreOrigins: string[] = [];
  const tryOrigin = (u: string | undefined): string => {
    try {
      return u ? new URL(u).origin : "";
    } catch {
      return "";
    }
  };
  const targetOrigins = new Set(
    [
      ...(orchestrator.validated.feOrigins || []),
      tryOrigin(orchestrator.validated.feUrl),
      tryOrigin(orchestrator.validated.beUrl),
    ].filter(Boolean)
  );
  if (activeProfile) {
    const profileOrigins = [
      ...resolveProfileApps(activeProfile).map((a) => tryOrigin(a.url)),
      tryOrigin(activeProfile.feUrl),
      tryOrigin(activeProfile.beUrl),
    ].filter(Boolean);
    if (requestedAppIds.length > 0 || profileOrigins.some((o) => targetOrigins.has(o))) {
      profileIgnoreOrigins = parseCsvOrigins(activeProfile.ignoreOrigins);
    }
  }

  const outDir = flags["out-dir"] ? expandHomePath(flags["out-dir"]) : path.join(evidenceRoot, `cli-${Date.now()}`);
  const ignoreOrigins = [...new Set([...profileIgnoreOrigins, ...parseCsvOrigins(flags["ignore-origin"])])];
  const primaryAppState = resolvedAppInputs[0]?.storageState;
  const storageState = expandHomePath(flags["storage-state"] || primaryAppState);
  if (storageState && !fs.existsSync(storageState)) {
    throw new Error(`Storage state not found: ${storageState}. Run 'pr-delivery auth-save' first.`);
  }
  for (const app of resolvedAppInputs) {
    const appState = expandHomePath(app.storageState);
    if (appState && !fs.existsSync(appState)) {
      throw new Error(
        `[BLOCKED] Storage state for app '${app.id}' not found at '${appState}'. Run Save Auth for '${app.id}' first.`
      );
    }
  }

  const mod = (await import(pathToFileURL(absScript).href)) as Partial<VerifyScriptModule>;
  if (typeof mod.run !== "function") {
    throw new Error(`Script ${absScript} must export 'async function run(page, driver, env)'.`);
  }

  let activeBrowser: Awaited<ReturnType<typeof launchBrowser>> | null = null;
  let signalCleaning = false;
  const handleSignal = (sig: NodeJS.Signals): void => {
    if (signalCleaning) return;
    signalCleaning = true;
    console.error(`[STOP] Received ${sig}; tearing down browser and managed process groups...`);
    Promise.resolve()
      .then(async () => {
        if (activeBrowser) {
          try {
            await activeBrowser.close();
          } catch {
            // best-effort browser close
          }
        }
        await orchestrator.teardown();
      })
      .finally(() => {
        process.exit(sig === "SIGINT" ? 130 : 143);
      });
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  const verifyStartedAtMs = Date.now();
  try {
    console.log(`[PHASE] Checking real target environment (${envMode})`);
    const envMeta = await orchestrator.prepare();
    console.log("[PHASE] Launching Playwright visual verification recorder");
    const playwright = await import("playwright-core");
    const browser = await launchBrowser(playwright, { headless: !flags.headed });
    activeBrowser = browser;
    const viewport = { width: 1280, height: 720 };
    const firstAppMeta = Object.values(envMeta.apps || {})[0];
    const resolvedContextState = storageState
      ? loadRemappedStorageState(
          storageState,
          firstAppMeta?.origin || new URL(envMeta.feUrl).origin,
          firstAppMeta?.originalOrigin
        )
      : undefined;
    const context = await browser.newContext({
      viewport,
      recordVideo: { dir: outDir, size: viewport },
      ...(resolvedContextState ? { storageState: resolvedContextState } : {}),
    });
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir,
      title: mod.title || path.basename(absScript),
      viewport,
      envMeta,
    });
    let finalized = false;
    try {
      await driver.init();
      await mod.run(page, driver, envMeta);
      finalized = true;
      const result = await driver.finalize(context, {
        requireApiCalls: Boolean(flags["require-api-calls"]),
        failOn5xx: !flags["allow-5xx"],
        failOnFailedAc: !flags["allow-failed-ac"],
        requireCaptures: !flags["allow-zero-ac"],
        ignoreOrigins,
      });
      await emitAutoLog(
        flags,
        `verify:${envMode}`,
        "PASS",
        `Verified ${result.captures.length} AC(s), ${result.networkAudit?.totalApiCalls ?? 0} API call(s)`,
        Date.now() - verifyStartedAtMs
      );
      console.log("[PASS] Real-environment visual verification completed!");
      console.log("  Video:", result.videoPath);
      console.log("  Network Proof:", result.networkProofPath, `(${result.networkAudit?.totalApiCalls ?? 0} API calls)`);
      console.log("  Evidence Table:", result.tablePath);
    } catch (err) {
      if (!finalized) {
        await driver.flushOnError(context);
      }
      await emitFailureAutoLog(
        flags,
        `verify:${envMode}`,
        err instanceof Error ? err.message : String(err),
        Date.now() - verifyStartedAtMs
      );
      throw err;
    } finally {
      activeBrowser = null;
      await browser.close();
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await orchestrator.teardown();
  }
}
