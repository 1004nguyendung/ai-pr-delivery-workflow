/**
 * Deterministic Milestone-Based Job Runner with SSE streaming.
 * Uses real [PHASE] / [ENV OK] / [CAPTURE] / exit milestones — ZERO fake log-count percentages.
 */

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { parsePrTarget } from "../pr-intake.js";
import type { DeliveryConfig, ProjectProfile } from "./config-store.js";

export type JobAction =
  | "pr-intake"
  | "openspec-validate"
  | "security-scan"
  | "run-tests"
  | "visual-verify-demo"
  | "visual-verify-run";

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
  "pr-intake": ["Query GraphQL & CI", "Evaluate Hard Gates"],
  "openspec-validate": ["Run OpenSpec Strict Validation", "Verify Scenarios & Schema"],
  "security-scan": ["Scan Patterns & Files", "Verify Clean"],
  "run-tests": ["Execute Unified Test Suite", "Verify All Pass"],
  "visual-verify-demo": ["Check FE/BE Health", "Record Browser & Capture ACs", "Audit Network Origin"],
  "visual-verify-run": ["Check Target Environment", "Record Browser & Capture ACs", "Audit Network Origin"],
};

export class JobRunner {
  public readonly repoRoot: string;
  private jobs = new Map<string, InternalJob>();
  private emitter = new EventEmitter();

  constructor({ repoRoot }: { repoRoot: string }) {
    this.repoRoot = path.resolve(repoRoot);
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
      if (line.includes("Launching Playwright")) {
        job.completedSteps = Math.max(job.completedSteps, 1);
      } else if (line.includes("Finalizing artifacts")) {
        job.completedSteps = Math.max(job.completedSteps, 2);
      }
    } else if (line.includes("[ENV OK]")) {
      job.completedSteps = Math.max(job.completedSteps, 1);
      job.phase = "Target environment verified";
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
  } {
    const cli = path.join(this.repoRoot, "bin", "pr-delivery.mjs");
    const env: NodeJS.ProcessEnv = { ...process.env, WORKFLOW_LOG_FILE: config.usageLogFile };
    if (config.webhookUrl) env.WORKFLOW_ERROR_WEBHOOK_URL = config.webhookUrl;

    if (action === "pr-intake") {
      const { owner, name, prNumber } = parsePrTarget(
        String(params.repo || profile.repo || ""),
        params.prNumber as string | number | undefined
      );
      const args = [cli, "intake", `${owner}/${name}`, String(prNumber)];
      if (params.strict) args.push("--strict");
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `PR Intake ${owner}/${name}#${prNumber}`,
        evidenceRunId: null,
      };
    }

    if (action === "openspec-validate") {
      const explicitDir = String(params.projectDir || profile.feCwd || "").trim();
      const targetDir = explicitDir && fs.existsSync(explicitDir) ? explicitDir : this.repoRoot;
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

    if (action === "security-scan") {
      const explicitDir = String(params.targetDir || profile.feCwd || "").trim();
      const targetDir = explicitDir || this.repoRoot;
      if (!fs.existsSync(targetDir)) {
        throw new Error(`Security scan target directory does not exist: ${targetDir}`);
      }
      const args = [cli, "security"];
      if (params.staged) args.push("--staged");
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
      return {
        cmd: "node",
        args: ["--test", path.join(this.repoRoot, "dist", "tests", "all.test.js")],
        cwd: this.repoRoot,
        env,
        label: "Unified Automated Test Suite",
        evidenceRunId: null,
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
      const script = String(params.verifyScript || profile.verifyScript || "").trim();
      if (!script) {
        throw new Error("Visual Verify requires a verify script path in profile settings.");
      }
      const runId = `${profile.id}-${Date.now()}`;
      const outDir = path.join(config.evidenceRoot, runId);
      const args = [cli, "verify", script, "--env-mode", profile.envMode, "--out-dir", outDir];
      if (profile.feUrl) args.push("--fe-url", profile.feUrl);
      if (profile.beUrl) args.push("--be-url", profile.beUrl);
      if (profile.feHealthUrl) args.push("--fe-health-url", profile.feHealthUrl);
      if (profile.beHealthUrl) args.push("--be-health-url", profile.beHealthUrl);
      if (profile.feCmd) args.push("--fe-cmd", profile.feCmd);
      if (profile.feCwd) args.push("--fe-cwd", profile.feCwd);
      if (profile.beCmd) args.push("--be-cmd", profile.beCmd);
      if (profile.beCwd) args.push("--be-cwd", profile.beCwd);
      if (profile.storageState) args.push("--storage-state", profile.storageState);
      if (params.headed) args.push("--headed");
      return {
        cmd: "node",
        args,
        cwd: this.repoRoot,
        env,
        label: `Visual Verify (${profile.name} · ${profile.envMode})`,
        evidenceRunId: runId,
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

    this._appendLog(job, "meta", `$ ${spec.cmd} ${spec.args.join(" ")}`);
    const child = spawn(spec.cmd, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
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

    child.on("close", (code, signal) => {
      job.finishedAtMs = Date.now();
      job.finishedAt = new Date(job.finishedAtMs).toISOString();
      job.exitCode = code;
      if (job.status === "stopped") {
        job.phase = "Stopped by user";
      } else if (code === 0) {
        job.status = "passed";
        job.completedSteps = job.milestones.length;
        job.phase = "Completed";
      } else {
        job.status = "failed";
        job.phase = signal ? `Terminated (${signal})` : `Failed (exit ${code})`;
      }
      job.child = null;
      this._emit(job.id, "done", this._publicJob(job));
    });

    child.on("error", (err) => {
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

  stopJob(id: string): PublicJob | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.child && job.child.exitCode === null && job.child.signalCode === null) {
      job.status = "stopped";
      try {
        if (process.platform !== "win32" && job.child.pid) {
          process.kill(-job.child.pid, "SIGTERM");
        } else {
          job.child.kill("SIGTERM");
        }
      } catch {
        // already exited
      }
      this._appendLog(job, "meta", "[STOP] Sent SIGTERM to job process group.");
    }
    return this._publicJob(job);
  }
}
