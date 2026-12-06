/**
 * Deterministic Milestone-Based Job Runner with SSE streaming.
 * Uses real [PHASE] / [ENV OK] / [CAPTURE] / exit milestones — ZERO fake log-count percentages.
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { parsePrTarget } from "../pr-intake.js";
import { parseBacklogTarget } from "../ticket-intake.js";
import {
  expandHomePath,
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

export interface JobLogEntry {
  ts: string;
  stream: "meta" | "stdout" | "stderr";
  line: string;
}

export interface PublicJob {
  id: string;
  action: string;
  label: string;
  profileId: string;
  status: "running" | "passed" | "failed" | "stopped";
  phase: string;
  milestones: string[];
  completedSteps: number;
  totalSteps: number;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  evidenceRunId: string | null;
  logs: JobLogEntry[];
}

interface InternalJob {
  id: string;
  action: string;
  label: string;
  profileId: string;
  status: "running" | "passed" | "failed" | "stopped";
  phase: string;
  milestones: string[];
  completedSteps: number;
  exitCode: number | null;
  startedAt: string;
  startedAtMs: number;
  finishedAt: string | null;
  finishedAtMs: number | null;
  evidenceRunId: string | null;
  logs: JobLogEntry[];
  child: ChildProcess | null;
}

export interface JobEvent {
  event: "log" | "done";
  payload: unknown;
}

const ACTION_MILESTONES: Record<string, string[]> = {
  "ticket-fetch": ["Fetch / Comment Backlog Ticket", "Render Structured Context"],
  "pr-intake": ["Query GraphQL & CI", "Evaluate Hard Gates"],
  "pr-reply": ["Post Review Thread Reply", "Confirm GitHub Thread State"],
  "openspec-init-local": ["Bootstrap Local OpenSpec", "Exclude in .git/info/exclude"],
  "openspec-validate": ["Run OpenSpec Strict Validation", "Verify Scenarios & Schema"],
  "openspec-scaffold": ["Parse OpenSpec Scenarios", "Write Playwright Verify Script"],
  "openspec-archive": ["Archive OpenSpec Change", "Merge Delta Specs"],
  "auth-save": ["Launch Login Browser", "Save Authenticated Session"],
  "security-scan": ["Scan Patterns & Files", "Verify Clean"],
  "run-tests": ["Prepare Test Runner", "Execute Test Suite"],
  "visual-verify-demo": ["Check FE/BE Health", "Record Browser & Capture ACs", "Audit Network Origin"],
  "visual-verify-run": ["Check Target Environment", "Record Browser & Capture ACs", "Audit Network Origin"],
  "evidence-upload": ["Upload Evidence to Backlog / PR", "Post Summary & Cleanup"],
};

export function detectProjectTestCommand(projectDir: string): string | null {
  const dir = path.resolve(projectDir);
  if (!fs.existsSync(dir)) return null;

  const pkgPath = path.join(dir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { scripts?: Record<string, string> };
      if (pkg?.scripts?.test && !pkg.scripts.test.includes("no test specified")) {
        if (fs.existsSync(path.join(dir, "pnpm-lock.yaml"))) return "pnpm test";
        if (fs.existsSync(path.join(dir, "yarn.lock"))) return "yarn test";
        if (fs.existsSync(path.join(dir, "bun.lockb")) || fs.existsSync(path.join(dir, "bun.lock"))) return "bun test";
        return "npm test";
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

const MAX_STORED_JOBS = 100;

export class JobRunner {
  public readonly repoRoot: string;
  public readonly configPath?: string;
  private jobs = new Map<string, InternalJob>();
  private emitter = new EventEmitter();

  constructor({ repoRoot, configPath }: { repoRoot: string; configPath?: string }) {
    this.repoRoot = path.resolve(repoRoot);
    this.configPath = configPath ? path.resolve(configPath) : undefined;
    this.emitter.setMaxListeners(100);
  }

  listJobs(): PublicJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, 30)
      .map((j) => this._publicJob(j));
  }

  getJob(id: string): PublicJob | null {
    const j = this.jobs.get(id);
    return j ? this._publicJob(j) : null;
  }

  clearEvidenceRunId(runId: string): void {
    const target = String(runId || "").trim();
    if (!target) return;
    for (const j of this.jobs.values()) {
      if (j.evidenceRunId === target) {
        j.evidenceRunId = null;
      }
    }
  }

  private _publicJob(j: InternalJob): PublicJob {
    return {
      id: j.id,
      action: j.action,
      label: j.label,
      profileId: j.profileId,
      status: j.status,
      phase: j.phase,
      milestones: j.milestones,
      completedSteps: j.completedSteps,
      totalSteps: j.milestones.length,
      exitCode: j.exitCode,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      durationMs: (j.finishedAtMs || Date.now()) - j.startedAtMs,
      evidenceRunId: j.evidenceRunId,
      logs: j.logs,
    };
  }

  private _emit(jobId: string, event: "log" | "done", payload: unknown): void {
    this.emitter.emit(`job:${jobId}`, { event, payload } satisfies JobEvent);
  }

  subscribe(jobId: string, listener: (evt: JobEvent) => void): () => void {
    const key = `job:${jobId}`;
    this.emitter.on(key, listener);
    return () => this.emitter.off(key, listener);
  }

  private _updateMilestoneFromLine(job: InternalJob, line: string): void {
    if (line.startsWith("[PHASE]")) {
      job.phase = line.replace("[PHASE]", "").trim();
      if (
        line.includes("Launching Playwright") ||
        line.includes("Evaluating PR hard gates") ||
        line.includes("Rendering structured ticket") ||
        line.includes("Downloading ") ||
        line.includes("Complete login in the browser") ||
        line.includes("Posting evidence table") ||
        line.includes("Cleaning up local evidence") ||
        line.includes("Archiving OpenSpec")
      ) {
        job.completedSteps = Math.max(job.completedSteps, 1);
      } else if (line.includes("Finalizing artifacts")) {
        job.completedSteps = Math.max(job.completedSteps, 2);
      }
    } else if (
      line.includes("[ENV OK]") ||
      line.includes("[OK] Initialized") ||
      line.includes("[OK] Scaffolded") ||
      line.includes("[OK] Backlog uploaded") ||
      line.includes("✔ ") ||
      line.includes('"summary"')
    ) {
      job.completedSteps = Math.max(job.completedSteps, 1);
      if (line.includes("[ENV OK]")) job.phase = "Target environment verified";
    } else if (line.startsWith("[CAPTURE]")) {
      job.phase = `Captured ${line.replace("[CAPTURE]", "").trim()}`;
    } else if (line.includes("[PASS]")) {
      job.completedSteps = job.milestones.length;
      job.phase = "Passed";
    }
  }

  private _appendLog(job: InternalJob, stream: "meta" | "stdout" | "stderr", line: string): void {
    const entry: JobLogEntry = { ts: new Date().toISOString().slice(11, 19), stream, line };
    job.logs.push(entry);
    if (job.logs.length > 2000) job.logs.shift();
    this._updateMilestoneFromLine(job, line);
    this._emit(job.id, "log", {
      entry,
      phase: job.phase,
      completedSteps: job.completedSteps,
      totalSteps: job.milestones.length,
    });
  }

  buildCommand(
    action: string,
    params: Record<string, unknown>,
    config: DeliveryConfig,
    profile: ProjectProfile
  ): {
    cmd: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    label: string;
    evidenceRunId: string | null;
    shell?: boolean;
    onSuccess?: (job: InternalJob) => void;
  } {
    const cli = path.join(this.repoRoot, "bin", "pr-delivery.mjs");
    const env: NodeJS.ProcessEnv = { ...process.env, WORKFLOW_LOG_FILE: config.usageLogFile };
    if (this.configPath) env.PR_DELIVERY_CONFIG_FILE = this.configPath;
    if (config.webhookUrl) env.WORKFLOW_ERROR_WEBHOOK_URL = config.webhookUrl;

    const resolveTargetDir = (): string => {
      const explicitDir = expandHomePath(String(params.projectDir || ""));
      if (explicitDir) {
        if (!fs.existsSync(explicitDir)) {
          throw new Error(`Project directory does not exist: ${explicitDir}`);
        }
        return explicitDir;
      }
      const layer = String(params.repoLayer || "").toLowerCase();
      return resolveProfileProjectDir(profile, this.repoRoot, layer, { strict: Boolean(layer && layer !== "fe") });
    };

    if (action === "ticket-fetch") {
      const target = parseBacklogTarget(
        String(params.ticket || ""),
        String(params.space || config.integrations?.backlogSpaceHost || "")
      );
      const args = [cli, "ticket", target.issueKey, "--space", target.spaceHost];
      const comment = String(params.comment || "").trim();
      if (comment) {
        args.push("--comment", comment);
      } else if (params.downloadAttachments) {
        const explicitDir = expandHomePath(String(params.attachmentsDir || ""));
        const attDir = explicitDir || path.join(config.evidenceRoot, `ticket-${target.issueKey}-attachments`);
        args.push("--attachments-dir", attDir);
      }
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: comment ? `Backlog Comment ${target.issueKey}` : `Backlog Ticket ${target.issueKey}`,
        evidenceRunId: null,
      };
    }

    if (action === "pr-reply") {
      const threadId = String(params.threadId || "").trim();
      const body = String(params.body || "").trim();
      if (!threadId) throw new Error("PR Reply requires a GraphQL review thread ID (PRRT_...).");
      if (!body) throw new Error("PR Reply requires a non-empty reply message.");
      const args = [cli, "reply", "--thread-id", threadId, "--body", body];
      if (params.resolve) args.push("--resolve");
      const hostname = String(params.hostname || "").trim();
      if (hostname && hostname !== "github.com") args.push("--hostname", hostname);
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `PR Reply (${threadId.slice(0, 14)}${params.resolve ? " + resolve" : ""})`,
        evidenceRunId: null,
      };
    }

    if (action === "pr-intake") {
      const layer = String(params.repoLayer || "").toLowerCase();
      const layerAppRepo =
        layer && layer !== "be" && layer !== "backend" && layer !== "fe"
          ? resolveProfileApps(profile).find((a) => a.id.toLowerCase() === layer)?.repo || ""
          : "";
      const fallbackRepo = layerAppRepo || profile.repo || "";
      const target = parsePrTarget(
        String(params.repo || fallbackRepo),
        params.prNumber as string | number | undefined
      );
      const rawUrl = String(params.repo || fallbackRepo).trim();
      const args =
        rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
          ? [cli, "intake", rawUrl]
          : target.hostname
            ? [cli, "intake", `https://${target.hostname}/${target.owner}/${target.name}/pull/${target.prNumber}`]
            : [cli, "intake", `${target.owner}/${target.name}`, String(target.prNumber)];
      if (params.strict) args.push("--strict");
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `PR Intake ${target.owner}/${target.name}#${target.prNumber}`,
        evidenceRunId: null,
      };
    }

    if (action === "openspec-init-local") {
      const targetDir = resolveTargetDir();
      return {
        cmd: "node",
        args: [cli, "openspec", "init-local", "--project", targetDir],
        cwd: this.repoRoot,
        env,
        label: `OpenSpec Init Local (${path.basename(targetDir)})`,
        evidenceRunId: null,
      };
    }

    if (action === "openspec-validate") {
      const targetDir = resolveTargetDir();
      const args = [cli, "openspec", "validate"];
      if (params.changeId) args.push(String(params.changeId));
      args.push("--project", targetDir);
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `OpenSpec Validate (${params.changeId || "all"})`,
        evidenceRunId: null,
      };
    }

    if (action === "openspec-scaffold") {
      const changeId = String(params.changeId || "").trim();
      if (!changeId) {
        throw new Error("Select a specific OpenSpec change before scaffolding.");
      }
      const targetDir = resolveTargetDir();
      const safeId = changeId.replace(/[^a-zA-Z0-9_-]/g, "-");
      const outPath = expandHomePath(String(params.outPath || "")) || path.join(config.evidenceRoot, `verify-${safeId}.mjs`);
      const cfgPath = this.configPath;
      return {
        cmd: "node",
        args: [cli, "openspec", "scaffold", changeId, "--project", targetDir, "--out", outPath],
        cwd: this.repoRoot,
        env,
        label: `OpenSpec Scaffold (${changeId})`,
        evidenceRunId: null,
        onSuccess: () => {
          if (!fs.existsSync(outPath)) return;
          try {
            const latest = loadConfig(cfgPath);
            const targetProfile = latest.profiles.find((p) => p.id === profile.id);
            if (targetProfile && targetProfile.verifyScript !== outPath) {
              targetProfile.verifyScript = outPath;
              saveConfig(latest, cfgPath);
            }
          } catch {
            // best-effort config sync
          }
        },
      };
    }

    if (action === "openspec-archive") {
      const changeId = String(params.changeId || "").trim();
      if (!changeId) {
        throw new Error("Select a specific OpenSpec change before archiving.");
      }
      const targetDir = resolveTargetDir();
      const args = [cli, "openspec", "archive", changeId, "--project", targetDir];
      if (params.skipSpecs) args.push("--skip-specs");
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `OpenSpec Archive (${changeId})`,
        evidenceRunId: null,
      };
    }

    if (action === "auth-save") {
      const isGithub = String(params.target || "").toLowerCase() === "github";
      const requestedAppId = String(params.appId || "").trim().toLowerCase();
      const targetApp = !isGithub && requestedAppId ? resolveProfileApp(profile, requestedAppId) : null;
      const fallbackApp = !isGithub && !targetApp ? resolveProfileApps(profile)[0] || null : null;
      const activeApp = targetApp || fallbackApp;

      const targetUrl = isGithub
        ? String(params.url || "https://github.com/login").trim()
        : String(params.url || activeApp?.url || profile.feUrl || "").trim();
      if (!targetUrl) {
        throw new Error(
          requestedAppId
            ? `App '${requestedAppId}' has no URL configured in Apps & Environments.`
            : "Auth Save requires a Frontend App URL in workspace settings (or explicit params.url)."
        );
      }
      const appSlug = activeApp ? activeApp.id : profile.id;
      const outPath = isGithub
        ? expandHomePath(String(params.out || config.integrations?.githubAuthState || "")) ||
          path.join(os.homedir(), ".pr-delivery-github.auth.json")
        : expandHomePath(String(params.out || activeApp?.storageState || profile.storageState || "")) ||
          path.join(config.evidenceRoot, `${profile.id}-${appSlug}.auth.json`);
      const cfgPath = this.configPath;
      return {
        cmd: "node",
        args: [cli, "auth-save", "--url", targetUrl, "--out", outPath],
        cwd: this.repoRoot,
        env,
        label: isGithub
          ? "Save GitHub Auth Session"
          : `Save Auth Session (${activeApp ? activeApp.name : profile.name})`,
        evidenceRunId: null,
        onSuccess: () => {
          if (!fs.existsSync(outPath)) return;
          try {
            const latest = loadConfig(cfgPath);
            if (isGithub) {
              latest.integrations = { ...latest.integrations, githubAuthState: outPath };
              saveConfig(latest, cfgPath);
            } else {
              const targetProfile = latest.profiles.find((p) => p.id === profile.id);
              if (targetProfile) {
                const matchedApp =
                  requestedAppId && Array.isArray(targetProfile.apps)
                    ? targetProfile.apps.find((a) => a.id.toLowerCase() === requestedAppId)
                    : Array.isArray(targetProfile.apps) && targetProfile.apps.length > 0 && activeApp
                      ? targetProfile.apps.find((a) => a.id === activeApp.id)
                      : null;
                if (matchedApp) {
                  matchedApp.storageState = outPath;
                  saveConfig(latest, cfgPath);
                } else if (targetProfile.storageState !== outPath) {
                  targetProfile.storageState = outPath;
                  saveConfig(latest, cfgPath);
                }
              }
            }
          } catch {
            // best-effort config sync
          }
        },
      };
    }

    if (action === "security-scan") {
      const explicitDir = expandHomePath(String(params.targetDir || ""));
      const layer = String(params.repoLayer || "").toLowerCase();
      const targetDir = explicitDir
        ? explicitDir
        : resolveProfileProjectDir(profile, this.repoRoot, layer, { strict: Boolean(layer && layer !== "fe") });
      if (!fs.existsSync(targetDir)) {
        throw new Error(`Security scan target directory does not exist: ${targetDir}`);
      }
      const args = [cli, "security"];
      if (params.staged) args.push("--staged");
      const autoLogTask = String(params.autoLogTask || "").trim();
      if (autoLogTask) args.push("--auto-log-task", autoLogTask);
      args.push(targetDir);
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `Security Scan (${params.staged ? "staged" : path.basename(targetDir)})`,
        evidenceRunId: null,
      };
    }

    if (action === "run-tests") {
      const layer = String(params.repoLayer || "").toLowerCase();
      const targetDir = resolveTargetDir();
      const matchedApp =
        layer && layer !== "be" && layer !== "backend" && layer !== "fe"
          ? resolveProfileApps(profile).find((a) => a.id.toLowerCase() === layer)
          : null;
      const layerCmd =
        layer === "be" || layer === "backend"
          ? String(profile.beTestCmd || profile.testCmd || "").trim()
          : matchedApp
            ? String(matchedApp.testCmd || profile.feTestCmd || profile.testCmd || "").trim()
            : layer === "fe"
              ? String(profile.feTestCmd || profile.testCmd || "").trim()
              : String(profile.testCmd || profile.feTestCmd || profile.beTestCmd || "").trim();
      const isExternalRepo = path.resolve(targetDir) !== path.resolve(this.repoRoot);
      const resolvedCmd = layerCmd || (isExternalRepo ? detectProjectTestCommand(targetDir) : null);
      if (resolvedCmd) {
        return {
          cmd: resolvedCmd,
          args: [],
          cwd: targetDir,
          env,
          label: `Project Tests (${path.basename(targetDir)}: ${resolvedCmd})`,
          evidenceRunId: null,
          shell: true,
        };
      }
      const yarnCmd = process.platform === "win32" ? "yarn.cmd" : "yarn";
      return {
        cmd: yarnCmd,
        args: ["test"],
        cwd: this.repoRoot,
        env,
        label: "Workflow Self-Tests (pr-delivery)",
        evidenceRunId: null,
        shell: process.platform === "win32",
      };
    }

    if (action === "visual-verify-demo") {
      const runId = `demo-${Date.now()}`;
      const outDir = path.join(config.evidenceRoot, runId);
      return {
        cmd: "node",
        args: [path.join(this.repoRoot, "examples", "demo-sandbox.mjs"), "--out-dir", outDir],
        cwd: this.repoRoot,
        env,
        label: "Full-Stack Local Demo Verification",
        evidenceRunId: runId,
      };
    }

    if (action === "visual-verify-run") {
      const script = expandHomePath(String(params.verifyScript || profile.verifyScript || ""));
      if (!script) {
        throw new Error("Visual Verify requires a verify script path in workspace settings.");
      }
      const runId = `${profile.id}-${Date.now()}`;
      const outDir = path.join(config.evidenceRoot, runId);
      const args = [cli, "verify", script, "--env-mode", profile.envMode, "--out-dir", outDir];

      const portPolicy = String(params.portPolicy || profile.portPolicy || "strict").trim();
      if (portPolicy) args.push("--port-policy", portPolicy);
      if (params.allowForeignPort) args.push("--allow-foreign-port");

      const configuredApps = resolveProfileApps(profile);
      const requestedApps = Array.isArray(params.apps)
        ? params.apps.map((a) => String(a).trim()).filter(Boolean)
        : String(params.apps || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);

      if (requestedApps.length > 0) {
        // Validate every requested app exists upfront (Wrong-App Guard)
        for (const appId of requestedApps) resolveProfileApp(profile, appId);
        args.push("--profile", profile.id, "--apps", requestedApps.join(","));
      } else if (Array.isArray(profile.apps) && profile.apps.length > 0) {
        const readyAppIds = configuredApps.filter((a) => Boolean(a.url)).map((a) => a.id);
        if (readyAppIds.length === 0) {
          throw new Error(
            "No configured frontend apps have a URL. Set at least one App URL in Apps & Environments."
          );
        }
        args.push("--profile", profile.id, "--apps", readyAppIds.join(","));
      } else {
        if (profile.feUrl) args.push("--fe-url", profile.feUrl);
        if (profile.feHealthUrl) args.push("--fe-health-url", profile.feHealthUrl);
        if (profile.feCmd) args.push("--fe-cmd", profile.feCmd);
        if (profile.feCwd) args.push("--fe-cwd", profile.feCwd);
        if (profile.storageState) args.push("--storage-state", profile.storageState);
      }

      if (profile.beUrl) args.push("--be-url", profile.beUrl);
      if (profile.beHealthUrl) args.push("--be-health-url", profile.beHealthUrl);
      if (profile.beCmd) args.push("--be-cmd", profile.beCmd);
      if (profile.beCwd) args.push("--be-cwd", profile.beCwd);
      if (profile.ignoreOrigins) args.push("--ignore-origin", profile.ignoreOrigins);
      const autoLogTask = String(params.autoLogTask || "").trim();
      if (autoLogTask) args.push("--auto-log-task", autoLogTask);
      if (params.requireApiCalls !== false) args.push("--require-api-calls");
      if (params.allow5xx) args.push("--allow-5xx");
      if (params.allowFailedAc) args.push("--allow-failed-ac");
      if (params.allowZeroAc) args.push("--allow-zero-ac");
      if (params.headed) args.push("--headed");

      const scopeTag = requestedApps.length > 0 ? requestedApps.join("+") : profile.name;
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `Visual Verify (${scopeTag} · ${profile.envMode} · ${portPolicy})`,
        evidenceRunId: runId,
      };
    }

    if (action === "evidence-upload") {
      const runId = String(params.runId || "").trim();
      if (!runId || runId.includes("..") || runId.includes("/") || runId.includes("\\")) {
        throw new Error("Select a valid evidence run before uploading.");
      }
      const rootAbs = path.resolve(config.evidenceRoot);
      const runDir = path.resolve(rootAbs, runId);
      if (!runDir.startsWith(rootAbs + path.sep) || !fs.existsSync(runDir)) {
        throw new Error(`Evidence run directory not found: ${runId}`);
      }
      const ticket = String(params.ticket || "").trim();
      const pr = String(params.pr || "").trim();
      if (!ticket && !pr) {
        throw new Error("Provide a Backlog ticket key/URL and/or a GitHub PR URL to upload evidence.");
      }
      const args = [cli, "upload", runDir];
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
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `Upload Evidence (${runId})`,
        evidenceRunId: runId,
        onSuccess: () => {
          // If local folder was actually removed by --cleanup, clear evidenceRunId on all jobs referencing it
          if (!fs.existsSync(runDir)) {
            this.clearEvidenceRunId(runId);
          }
        },
      };
    }

    throw new Error(`Unsupported action: '${action}'`);
  }

  startJob(
    action: string,
    params: Record<string, unknown> | undefined,
    config: DeliveryConfig,
    profile: ProjectProfile
  ): PublicJob {
    const spec = this.buildCommand(action, params || {}, config, profile);
    const id = crypto.randomBytes(6).toString("hex");
    const startedAtMs = Date.now();
    const milestones = ACTION_MILESTONES[action] || ["Run", "Complete"];
    const job: InternalJob = {
      id,
      action,
      label: spec.label,
      profileId: profile.id,
      status: "running",
      phase: milestones[0],
      milestones,
      completedSteps: 0,
      exitCode: null,
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      finishedAt: null,
      finishedAtMs: null,
      evidenceRunId: spec.evidenceRunId,
      logs: [],
      child: null,
    };
    this.jobs.set(id, job);
    this._evictOldJobs();

    this._appendLog(job, "meta", `$ ${spec.cmd} ${spec.args.join(" ")}`);
    const child = spawn(spec.cmd, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      shell: Boolean(spec.shell),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    job.child = child;

    const wire = (s: Readable | null, name: "stdout" | "stderr"): void => {
      if (!s) return;
      let buf = "";
      s.on("data", (c: Buffer) => {
        buf += c.toString("utf-8");
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() || "";
        for (const line of parts) this._appendLog(job, name, line);
      });
      s.on("end", () => {
        if (buf.trim()) this._appendLog(job, name, buf);
      });
    };
    wire(child.stdout, "stdout");
    wire(child.stderr, "stderr");

    let settled = false;
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      job.finishedAtMs = Date.now();
      job.finishedAt = new Date(job.finishedAtMs).toISOString();
      job.exitCode = code;
      if (job.status === "stopped") {
        job.phase = "Stopped by user";
      } else if (code === 0) {
        job.status = "passed";
        job.completedSteps = job.milestones.length;
        job.phase = "Completed";
        try {
          spec.onSuccess?.(job);
        } catch {
          // ignore post-success hook errors
        }
      } else {
        job.status = "failed";
        job.phase = signal ? `Terminated (${signal})` : `Failed (exit ${code})`;
      }
      job.child = null;
      this._emit(job.id, "done", this._publicJob(job));
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      this._appendLog(job, "stderr", `[ALERT] Spawn error: ${err.message}`);
      job.status = "failed";
      job.phase = "Spawn error";
      job.finishedAtMs = Date.now();
      job.finishedAt = new Date(job.finishedAtMs).toISOString();
      job.child = null;
      this._emit(job.id, "done", this._publicJob(job));
    });

    return this._publicJob(job);
  }

  private _isProcessGroupAlive(child: ChildProcess): boolean {
    if (process.platform !== "win32" && child.pid) {
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException)?.code === "EPERM";
      }
    }
    return child.exitCode === null && child.signalCode === null;
  }

  private _stopJobInternal(
    job: InternalJob,
    graceMs: number,
    keepAlive: boolean
  ): { child: ChildProcess | null; killTimer: ReturnType<typeof setTimeout> | null } {
    if (!job.child || !this._isProcessGroupAlive(job.child)) {
      return { child: null, killTimer: null };
    }
    const child = job.child;
    job.status = "stopped";
    const sendSig = (signal: NodeJS.Signals): void => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, signal);
        } else if (process.platform === "win32" && child.pid) {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            timeout: 5000,
          });
        } else {
          child.kill(signal);
        }
      } catch {
        // already exited
      }
    };
    sendSig("SIGTERM");
    this._appendLog(job, "meta", "[STOP] Sent SIGTERM to job process group.");
    const killTimer = setTimeout(() => {
      if (this._isProcessGroupAlive(child)) {
        sendSig("SIGKILL");
        this._appendLog(job, "meta", "[STOP] Escalated to SIGKILL for unresponsive job process group.");
      }
    }, graceMs);
    if (!keepAlive) killTimer.unref();
    child.once("close", () => {
      if (!this._isProcessGroupAlive(child)) clearTimeout(killTimer);
    });
    return { child, killTimer };
  }

  stopJob(id: string, graceMs = 2000): PublicJob | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    this._stopJobInternal(job, graceMs, false);
    return this._publicJob(job);
  }

  private _evictOldJobs(): void {
    if (this.jobs.size <= MAX_STORED_JOBS) return;
    const finished = [...this.jobs.values()]
      .filter((j) => j.status !== "running")
      .sort((a, b) => a.startedAtMs - b.startedAtMs);
    for (const old of finished) {
      if (this.jobs.size <= MAX_STORED_JOBS) break;
      this.jobs.delete(old.id);
    }
  }

  stopAllRunningJobs(graceMs = 2000): void {
    for (const job of this.jobs.values()) {
      if (job.status === "running") {
        this.stopJob(job.id, graceMs);
      }
    }
  }

  async stopAllRunningJobsAsync(graceMs = 2000): Promise<void> {
    const waiters: Array<Promise<void>> = [];
    for (const job of this.jobs.values()) {
      if (job.status !== "running") continue;
      const { child, killTimer } = this._stopJobInternal(job, graceMs, true);
      if (child && this._isProcessGroupAlive(child)) {
        waiters.push(
          new Promise<void>((resolve) => {
            let settled = false;
            const finish = (): void => {
              if (settled) return;
              settled = true;
              if (killTimer) clearTimeout(killTimer);
              clearTimeout(capTimer);
              clearInterval(pollTimer);
              child.off("close", onClose);
              resolve();
            };
            const onClose = (): void => {
              if (!this._isProcessGroupAlive(child)) finish();
            };
            // Keep timers ref'd while actively awaiting teardown so Node's event loop
            // does not exit before SIGKILL escalation finishes on Linux (dash).
            const pollTimer = setInterval(() => {
              if (!this._isProcessGroupAlive(child)) finish();
            }, 50);
            const capTimer = setTimeout(finish, graceMs + 750);
            child.once("close", onClose);
          })
        );
      } else if (killTimer) {
        clearTimeout(killTimer);
      }
    }
    if (waiters.length > 0) {
      await Promise.all(waiters);
    }
  }
}
