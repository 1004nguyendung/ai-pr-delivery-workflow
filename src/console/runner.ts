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
import { expandHomePath } from "../utils/fs-utils.js";
import {
  isProcessGroupAlive,
  signalProcessGroup,
  waitForProcessGroupExit,
} from "../utils/process-utils.js";
import { resolveProfileProjectDir, type DeliveryConfig, type ProjectProfile } from "./config-store.js";
import {
  buildJobCommand,
  detectProjectTestCommand,
  type BuiltJobCommand,
  type JobAction,
} from "./runner-commands.js";

export { detectProjectTestCommand, type JobAction };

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
  ): BuiltJobCommand {
    const cli = path.join(this.repoRoot, "bin", "pr-delivery.mjs");
    const env: NodeJS.ProcessEnv = { ...process.env, WORKFLOW_LOG_FILE: config.usageLogFile };
    if (this.configPath) env.PR_DELIVERY_CONFIG_FILE = this.configPath;
    if (config.webhookUrl) env.WORKFLOW_ERROR_WEBHOOK_URL = config.webhookUrl;

    const resolveTargetDir = (p: Record<string, unknown>): string => {
      const explicitDir = expandHomePath(String(p.projectDir || ""));
      if (explicitDir) {
        if (!fs.existsSync(explicitDir)) {
          throw new Error(`Project directory does not exist: ${explicitDir}`);
        }
        return explicitDir;
      }
      const layer = String(p.repoLayer || "").toLowerCase();
      return resolveProfileProjectDir(profile, this.repoRoot, layer, { strict: Boolean(layer && layer !== "fe") });
    };

    return buildJobCommand(action, params, {
      repoRoot: this.repoRoot,
      configPath: this.configPath,
      cli,
      env,
      config,
      profile,
      clearEvidenceRunId: (id) => this.clearEvidenceRunId(id),
      resolveTargetDir,
    });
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
          spec.onSuccess?.();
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

  private _stopJobInternal(
    job: InternalJob,
    graceMs: number,
    keepAlive: boolean
  ): { child: ChildProcess | null; killTimer: ReturnType<typeof setTimeout> | null } {
    if (job.status !== "running" || !job.child || !isProcessGroupAlive(job.child)) {
      return { child: null, killTimer: null };
    }
    const child = job.child;
    job.status = "stopped";
    signalProcessGroup(child, "SIGTERM");
    this._appendLog(job, "meta", "[STOP] Sent SIGTERM to job process group.");
    const killTimer = setTimeout(() => {
      if (isProcessGroupAlive(child)) {
        signalProcessGroup(child, "SIGKILL");
        this._appendLog(job, "meta", "[STOP] Escalated to SIGKILL for unresponsive job process group.");
      }
    }, graceMs);
    if (!keepAlive) killTimer.unref();
    child.once("close", () => {
      if (!isProcessGroupAlive(child)) clearTimeout(killTimer);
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
      if (child && isProcessGroupAlive(child)) {
        waiters.push(
          waitForProcessGroupExit(child, graceMs + 750, { keepAlive: true }).then(() => {
            if (killTimer) clearTimeout(killTimer);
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
