/**
 * Modular Console Job Command Builders (replaces 430-line monolithic `if` chain).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePrTarget } from "../pr-intake.js";
import { parseBacklogTarget } from "../ticket-intake.js";
import { expandHomePath } from "../utils/fs-utils.js";
import {
  loadConfig,
  resolveProfileApp,
  resolveProfileApps,
  resolveProfileProjectDir,
  saveConfig,
  type DeliveryConfig,
  type ProjectProfile,
} from "./config-store.js";

export type JobAction =
  | "ticket-fetch"
  | "pr-intake"
  | "pr-reply"
  | "openspec-init-local"
  | "openspec-validate"
  | "openspec-scaffold"
  | "openspec-archive"
  | "auth-save"
  | "security-scan"
  | "run-tests"
  | "visual-verify-demo"
  | "visual-verify-run"
  | "evidence-upload";

export interface BuiltJobCommand {
  cmd: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  label: string;
  evidenceRunId: string | null;
  shell?: boolean;
  onSuccess?: () => void;
}

export interface CommandBuilderContext {
  repoRoot: string;
  configPath?: string;
  cli: string;
  env: NodeJS.ProcessEnv;
  config: DeliveryConfig;
  profile: ProjectProfile;
  clearEvidenceRunId: (runId: string) => void;
  resolveTargetDir: (params: Record<string, unknown>) => string;
}

type ActionCommandBuilder = (params: Record<string, unknown>, ctx: CommandBuilderContext) => BuiltJobCommand;

function detectNodePackageManagerInTree(startDir: string): "pnpm" | "yarn" | "bun" | "npm" {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, "pnpm-lock.yaml"))) return "pnpm";
    if (fs.existsSync(path.join(cur, "yarn.lock"))) return "yarn";
    if (fs.existsSync(path.join(cur, "bun.lockb")) || fs.existsSync(path.join(cur, "bun.lock"))) return "bun";
    if (fs.existsSync(path.join(cur, "package-lock.json"))) return "npm";
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "npm";
}

export function detectProjectTestCommand(projectDir: string): string | null {
  const dir = path.resolve(projectDir);
  if (!fs.existsSync(dir)) return null;

  const pkgPath = path.join(dir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { scripts?: Record<string, string> };
      if (pkg?.scripts?.test && !pkg.scripts.test.includes("no test specified")) {
        return `${detectNodePackageManagerInTree(dir)} test`;
      }
    } catch {
      // ignore malformed package.json
    }
  }
  if (fs.existsSync(path.join(dir, "gradlew")) || fs.existsSync(path.join(dir, "gradlew.bat"))) {
    return process.platform === "win32" ? "gradlew.bat test" : "./gradlew test";
  }
  if (fs.existsSync(path.join(dir, "pom.xml"))) return "mvn test";
  if (fs.existsSync(path.join(dir, "go.mod"))) return "go test ./...";
  if (fs.existsSync(path.join(dir, "Cargo.toml"))) return "cargo test";
  if (
    fs.existsSync(path.join(dir, "pytest.ini")) ||
    fs.existsSync(path.join(dir, "pyproject.toml")) ||
    fs.existsSync(path.join(dir, "conftest.py"))
  ) {
    return "pytest";
  }
  if (fs.existsSync(path.join(dir, "Makefile"))) {
    try {
      const mk = fs.readFileSync(path.join(dir, "Makefile"), "utf-8");
      if (/^test\s*:/m.test(mk)) return "make test";
    } catch {
      // ignore
    }
  }
  return null;
}

const ACTION_BUILDERS: Record<JobAction, ActionCommandBuilder> = {
  "ticket-fetch": (params, ctx) => {
    const target = parseBacklogTarget(
      String(params.ticket || ""),
      String(params.space || ctx.config.integrations?.backlogSpaceHost || "")
    );
    const args = [ctx.cli, "ticket", target.issueKey, "--space", target.spaceHost];
    const comment = String(params.comment || "").trim();
    if (comment) {
      args.push("--comment", comment);
    } else if (params.downloadAttachments) {
      const explicitDir = expandHomePath(String(params.attachmentsDir || ""));
      // Store under dot-prefixed dir so Visual Evidence Board never mistakes ticket attachments for verify runs
      const attDir = explicitDir || path.join(ctx.config.evidenceRoot, ".ticket-attachments", target.issueKey);
      args.push("--attachments-dir", attDir);
    }
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: comment ? `Backlog Comment ${target.issueKey}` : `Backlog Ticket ${target.issueKey}`,
      evidenceRunId: null,
    };
  },

  "pr-reply": (params, ctx) => {
    const threadId = String(params.threadId || "").trim();
    const body = String(params.body || "").trim();
    if (!threadId) throw new Error("PR Reply requires a GraphQL review thread ID (PRRT_...).");
    if (!body) throw new Error("PR Reply requires a non-empty reply message.");
    const args = [ctx.cli, "reply", "--thread-id", threadId, "--body", body];
    if (params.resolve) args.push("--resolve");
    const hostname = String(params.hostname || "").trim();
    if (hostname && hostname !== "github.com") args.push("--hostname", hostname);
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `PR Reply (${threadId.slice(0, 14)}${params.resolve ? " + resolve" : ""})`,
      evidenceRunId: null,
    };
  },

  "pr-intake": (params, ctx) => {
    const layer = String(params.repoLayer || "").toLowerCase();
    const layerAppRepo =
      layer && layer !== "be" && layer !== "backend" && layer !== "fe"
        ? resolveProfileApps(ctx.profile).find((a) => a.id.toLowerCase() === layer)?.repo || ""
        : "";
    const fallbackRepo = layerAppRepo || ctx.profile.repo || "";
    const target = parsePrTarget(String(params.repo || fallbackRepo), params.prNumber as string | number | undefined);
    const rawUrl = String(params.repo || fallbackRepo).trim();
    const args =
      rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? [ctx.cli, "intake", rawUrl]
        : target.hostname
          ? [ctx.cli, "intake", `https://${target.hostname}/${target.owner}/${target.name}/pull/${target.prNumber}`]
          : [ctx.cli, "intake", `${target.owner}/${target.name}`, String(target.prNumber)];
    if (params.strict) args.push("--strict");
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `PR Intake ${target.owner}/${target.name}#${target.prNumber}`,
      evidenceRunId: null,
    };
  },

  "openspec-init-local": (params, ctx) => {
    const targetDir = ctx.resolveTargetDir(params);
    return {
      cmd: process.execPath,
      args: [ctx.cli, "openspec", "init-local", "--project", targetDir],
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `OpenSpec Init Local (${path.basename(targetDir)})`,
      evidenceRunId: null,
    };
  },

  "openspec-validate": (params, ctx) => {
    const targetDir = ctx.resolveTargetDir(params);
    const args = [ctx.cli, "openspec", "validate"];
    if (params.changeId) args.push(String(params.changeId));
    args.push("--project", targetDir);
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `OpenSpec Validate (${params.changeId || "all"})`,
      evidenceRunId: null,
    };
  },

  "openspec-scaffold": (params, ctx) => {
    const changeId = String(params.changeId || "").trim();
    if (!changeId) throw new Error("Select a specific OpenSpec change before scaffolding.");
    const targetDir = ctx.resolveTargetDir(params);
    const safeId = changeId.replace(/[^a-zA-Z0-9_-]/g, "-");
    const outPath = expandHomePath(String(params.outPath || "")) || path.join(ctx.config.evidenceRoot, `verify-${safeId}.mjs`);
    return {
      cmd: process.execPath,
      args: [ctx.cli, "openspec", "scaffold", changeId, "--project", targetDir, "--out", outPath],
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `OpenSpec Scaffold (${changeId})`,
      evidenceRunId: null,
      onSuccess: () => {
        if (!fs.existsSync(outPath)) return;
        try {
          const latest = loadConfig(ctx.configPath);
          const targetProfile = latest.profiles.find((p) => p.id === ctx.profile.id);
          if (targetProfile && targetProfile.verifyScript !== outPath) {
            targetProfile.verifyScript = outPath;
            saveConfig(latest, ctx.configPath);
          }
        } catch {
          // best-effort config sync
        }
      },
    };
  },

  "openspec-archive": (params, ctx) => {
    const changeId = String(params.changeId || "").trim();
    if (!changeId) throw new Error("Select a specific OpenSpec change before archiving.");
    const targetDir = ctx.resolveTargetDir(params);
    const args = [ctx.cli, "openspec", "archive", changeId, "--project", targetDir];
    if (params.skipSpecs) args.push("--skip-specs");
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `OpenSpec Archive (${changeId})`,
      evidenceRunId: null,
    };
  },

  "auth-save": (params, ctx) => {
    const isGithub = String(params.target || "").toLowerCase() === "github";
    const requestedAppId = String(params.appId || "").trim().toLowerCase();
    const targetApp = !isGithub && requestedAppId ? resolveProfileApp(ctx.profile, requestedAppId) : null;
    const fallbackApp = !isGithub && !targetApp ? resolveProfileApps(ctx.profile)[0] || null : null;
    const activeApp = targetApp || fallbackApp;
    const isMultiAppPortal = Boolean(
      !isGithub && Array.isArray(ctx.profile.apps) && ctx.profile.apps.length > 0 && activeApp
    );

    const targetUrl = isGithub
      ? String(params.url || "https://github.com/login").trim()
      : String(params.url || activeApp?.url || ctx.profile.feUrl || "").trim();
    if (!targetUrl) {
      throw new Error(
        requestedAppId
          ? `App '${requestedAppId}' has no URL configured in Apps & Environments.`
          : "Auth Save requires a Frontend App URL in workspace settings (or explicit params.url)."
      );
    }

    const appSlug = activeApp ? activeApp.id : ctx.profile.id;
    const defaultPortalAuthPath = path.join(os.homedir(), `.pr-delivery-${ctx.profile.id}-${appSlug}.auth.json`);
    // Multi-app portals MUST NEVER fall back to legacy profile.storageState or overwrite another portal's session.
    // Default path lives in os.homedir() (0600, persistent across reboots), never in volatile /tmp evidenceRoot.
    const existingAppState = isMultiAppPortal
      ? activeApp?.storageState || ""
      : activeApp?.storageState || ctx.profile.storageState || "";
    const outPath = isGithub
      ? expandHomePath(String(params.out || ctx.config.integrations?.githubAuthState || "")) ||
        path.join(os.homedir(), ".pr-delivery-github.auth.json")
      : expandHomePath(String(params.out || existingAppState)) || defaultPortalAuthPath;

    return {
      cmd: process.execPath,
      args: [ctx.cli, "auth-save", "--url", targetUrl, "--out", outPath],
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: isGithub
        ? "Save GitHub Auth Session"
        : `Save Auth Session (${activeApp ? activeApp.name : ctx.profile.name})`,
      evidenceRunId: null,
      onSuccess: () => {
        if (!fs.existsSync(outPath)) return;
        try {
          const latest = loadConfig(ctx.configPath);
          if (isGithub) {
            latest.integrations = { ...latest.integrations, githubAuthState: outPath };
            saveConfig(latest, ctx.configPath);
          } else {
            const targetProfile = latest.profiles.find((p) => p.id === ctx.profile.id);
            if (targetProfile) {
              const matchedApp =
                requestedAppId && Array.isArray(targetProfile.apps)
                  ? targetProfile.apps.find((a) => a.id.toLowerCase() === requestedAppId)
                  : Array.isArray(targetProfile.apps) && targetProfile.apps.length > 0 && activeApp
                    ? targetProfile.apps.find((a) => a.id === activeApp.id)
                    : null;
              if (matchedApp) {
                matchedApp.storageState = outPath;
                saveConfig(latest, ctx.configPath);
              } else if (targetProfile.storageState !== outPath) {
                targetProfile.storageState = outPath;
                saveConfig(latest, ctx.configPath);
              }
            }
          }
        } catch {
          // best-effort config sync
        }
      },
    };
  },

  "security-scan": (params, ctx) => {
    const explicitDir = expandHomePath(String(params.targetDir || ""));
    const layer = String(params.repoLayer || "").toLowerCase();
    const targetDir = explicitDir
      ? explicitDir
      : resolveProfileProjectDir(ctx.profile, ctx.repoRoot, layer, { strict: Boolean(layer && layer !== "fe") });
    if (!fs.existsSync(targetDir)) {
      throw new Error(`Security scan target directory does not exist: ${targetDir}`);
    }
    const args = [ctx.cli, "security"];
    if (params.staged) args.push("--staged");
    const autoLogTask = String(params.autoLogTask || "").trim();
    if (autoLogTask) args.push("--auto-log-task", autoLogTask);
    args.push(targetDir);
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `Security Scan (${params.staged ? "staged" : path.basename(targetDir)})`,
      evidenceRunId: null,
    };
  },

  "run-tests": (params, ctx) => {
    const layer = String(params.repoLayer || "").toLowerCase();
    const targetDir = ctx.resolveTargetDir(params);
    const matchedApp =
      layer && layer !== "be" && layer !== "backend" && layer !== "fe"
        ? resolveProfileApps(ctx.profile).find((a) => a.id.toLowerCase() === layer)
        : null;
    const layerCmd =
      layer === "be" || layer === "backend"
        ? String(ctx.profile.beTestCmd || ctx.profile.testCmd || "").trim()
        : matchedApp
          ? String(matchedApp.testCmd || ctx.profile.feTestCmd || ctx.profile.testCmd || "").trim()
          : layer === "fe"
            ? String(ctx.profile.feTestCmd || ctx.profile.testCmd || "").trim()
            : String(ctx.profile.testCmd || ctx.profile.feTestCmd || ctx.profile.beTestCmd || "").trim();
    const isExternalRepo = path.resolve(targetDir) !== path.resolve(ctx.repoRoot);
    const resolvedCmd = layerCmd || (isExternalRepo ? detectProjectTestCommand(targetDir) : null);
    if (resolvedCmd) {
      return {
        cmd: resolvedCmd,
        args: [],
        cwd: targetDir,
        env: ctx.env,
        label: `Project Tests (${path.basename(targetDir)}: ${resolvedCmd})`,
        evidenceRunId: null,
        shell: true,
      };
    }
    if (isExternalRepo) {
      throw new Error(
        `[BLOCKED] Could not auto-detect a test command in '${targetDir}'. Set Test Command in Apps & Env instead of falling back to workflow self-tests.`
      );
    }
    const yarnCmd = process.platform === "win32" ? "yarn.cmd" : "yarn";
    return {
      cmd: yarnCmd,
      args: ["test"],
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: "Workflow Self-Tests (pr-delivery)",
      evidenceRunId: null,
      shell: process.platform === "win32",
    };
  },

  "visual-verify-demo": (_params, ctx) => {
    const runId = `demo-${Date.now()}`;
    const outDir = path.join(ctx.config.evidenceRoot, runId);
    return {
      cmd: process.execPath,
      args: [path.join(ctx.repoRoot, "examples", "demo-sandbox.mjs"), "--out-dir", outDir],
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: "Full-Stack Local Demo Verification",
      evidenceRunId: runId,
    };
  },

  "visual-verify-run": (params, ctx) => {
    const script = expandHomePath(String(params.verifyScript || ctx.profile.verifyScript || ""));
    if (!script) throw new Error("Visual Verify requires a verify script path in workspace settings.");
    const runId = `${ctx.profile.id}-${Date.now()}`;
    const outDir = path.join(ctx.config.evidenceRoot, runId);
    const args = [ctx.cli, "verify", script, "--env-mode", ctx.profile.envMode, "--out-dir", outDir];

    const portPolicy = String(params.portPolicy || ctx.profile.portPolicy || "strict").trim();
    if (portPolicy) args.push("--port-policy", portPolicy);
    if (params.allowForeignPort) args.push("--allow-foreign-port");

    const configuredApps = resolveProfileApps(ctx.profile);
    const requestedApps = Array.isArray(params.apps)
      ? params.apps.map((a) => String(a).trim()).filter(Boolean)
      : String(params.apps || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

    if (requestedApps.length > 0) {
      for (const appId of requestedApps) resolveProfileApp(ctx.profile, appId);
      args.push("--profile", ctx.profile.id, "--apps", requestedApps.join(","));
    } else if (Array.isArray(ctx.profile.apps) && ctx.profile.apps.length > 0) {
      const readyAppIds = configuredApps.filter((a) => Boolean(a.url)).map((a) => a.id);
      if (readyAppIds.length === 0) {
        throw new Error("No configured frontend apps have a URL. Set at least one App URL in Apps & Environments.");
      }
      args.push("--profile", ctx.profile.id, "--apps", readyAppIds.join(","));
    } else {
      if (ctx.profile.feUrl) args.push("--fe-url", ctx.profile.feUrl);
      if (ctx.profile.feHealthUrl) args.push("--fe-health-url", ctx.profile.feHealthUrl);
      if (ctx.profile.feCmd) args.push("--fe-cmd", ctx.profile.feCmd);
      if (ctx.profile.feCwd) args.push("--fe-cwd", ctx.profile.feCwd);
      if (ctx.profile.storageState) args.push("--storage-state", ctx.profile.storageState);
    }

    if (ctx.profile.beUrl) args.push("--be-url", ctx.profile.beUrl);
    if (ctx.profile.beHealthUrl) args.push("--be-health-url", ctx.profile.beHealthUrl);
    if (ctx.profile.beCmd) args.push("--be-cmd", ctx.profile.beCmd);
    if (ctx.profile.beCwd) args.push("--be-cwd", ctx.profile.beCwd);
    if (ctx.profile.ignoreOrigins) args.push("--ignore-origin", ctx.profile.ignoreOrigins);
    const autoLogTask = String(params.autoLogTask || "").trim();
    if (autoLogTask) args.push("--auto-log-task", autoLogTask);
    if (params.requireApiCalls !== false) args.push("--require-api-calls");
    if (params.allow5xx) args.push("--allow-5xx");
    if (params.allowFailedAc) args.push("--allow-failed-ac");
    if (params.allowZeroAc) args.push("--allow-zero-ac");
    if (params.headed) args.push("--headed");

    const scopeTag = requestedApps.length > 0 ? requestedApps.join("+") : ctx.profile.name;
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `Visual Verify (${scopeTag} · ${ctx.profile.envMode} · ${portPolicy})`,
      evidenceRunId: runId,
    };
  },

  "evidence-upload": (params, ctx) => {
    const runId = String(params.runId || "").trim();
    if (!runId || runId.includes("..") || runId.includes("/") || runId.includes("\\")) {
      throw new Error("Select a valid evidence run before uploading.");
    }
    const rootAbs = path.resolve(ctx.config.evidenceRoot);
    const runDir = path.resolve(rootAbs, runId);
    if (!runDir.startsWith(rootAbs + path.sep) || !fs.existsSync(runDir)) {
      throw new Error(`Evidence run directory not found: ${runId}`);
    }
    const ticket = String(params.ticket || "").trim();
    const pr = String(params.pr || "").trim();
    if (!ticket && !pr) {
      throw new Error("Provide a Backlog ticket key/URL and/or a GitHub PR URL to upload evidence.");
    }
    const args = [ctx.cli, "upload", runDir];
    if (ticket) args.push("--ticket", ticket);
    if (pr) args.push("--pr", pr);
    const ghAuth = expandHomePath(String(params.githubAuth || ""));
    if (ghAuth) args.push("--github-auth", ghAuth);
    const maxFileMb = Number(params.maxFileMb);
    if (Number.isFinite(maxFileMb) && maxFileMb > 0) args.push("--max-file-mb", String(maxFileMb));
    if (params.updatePrBody) args.push("--update-pr-body");
    if (params.cleanup) args.push("--cleanup");
    if (params.headed) args.push("--headed");
    return {
      cmd: process.execPath,
      args,
      cwd: ctx.repoRoot,
      env: ctx.env,
      label: `Upload Evidence (${runId})`,
      evidenceRunId: runId,
      onSuccess: () => {
        if (!fs.existsSync(runDir)) {
          ctx.clearEvidenceRunId(runId);
        }
      },
    };
  },
};

export function buildJobCommand(
  action: string,
  params: Record<string, unknown>,
  ctx: CommandBuilderContext
): BuiltJobCommand {
  const builder = ACTION_BUILDERS[action as JobAction];
  if (!builder) throw new Error(`Unsupported action: '${action}'`);
  return builder(params, ctx);
}
