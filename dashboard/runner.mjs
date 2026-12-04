/**
 * Realtime Job Runner with progress phases, buffered logs, and SSE pub/sub.
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import path from "node:path";

export class JobRunner {
  constructor({ repoRoot }) {
    this.repoRoot = path.resolve(repoRoot);
    this.jobs = new Map();
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
  }

  listJobs() {
    return [...this.jobs.values()]
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, 30)
      .map((j) => this._publicJob(j));
  }

  getJob(id) {
    const j = this.jobs.get(id);
    return j ? this._publicJob(j) : null;
  }

  _publicJob(j) {
    return {
      id: j.id,
      action: j.action,
      label: j.label,
      profileId: j.profileId,
      status: j.status,
      progress: j.progress,
      phase: j.phase,
      exitCode: j.exitCode,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      durationMs: (j.finishedAtMs || Date.now()) - j.startedAtMs,
      evidenceRunId: j.evidenceRunId,
      logs: j.logs,
    };
  }

  _emit(jobId, event, payload) {
    this.emitter.emit(`job:${jobId}`, { event, payload });
  }

  subscribe(jobId, listener) {
    const key = `job:${jobId}`;
    this.emitter.on(key, listener);
    return () => this.emitter.off(key, listener);
  }

  _appendLog(job, stream, line) {
    const entry = {
      ts: new Date().toISOString().slice(11, 19),
      stream,
      line,
    };
    job.logs.push(entry);
    if (job.logs.length > 2000) {
      job.logs.shift();
    }

    // Heuristic progress milestones from tool output
    if (line.includes("[ENV OK]")) {
      job.progress = Math.max(job.progress, 35);
      job.phase = "Environment ready";
    } else if (line.includes("Running") || line.includes("=== ")) {
      job.progress = Math.max(job.progress, 25);
    } else if (line.includes("Visual verification completed") || line.includes("[PASS]")) {
      job.progress = Math.max(job.progress, 90);
      job.phase = "Verification complete";
    } else if (job.progress < 80) {
      job.progress = Math.min(80, job.progress + 3);
    }

    this._emit(job.id, "log", { entry, progress: job.progress, phase: job.phase });
  }

  buildCommand(action, params, config, profile) {
    const env = {
      ...process.env,
      WORKFLOW_LOG_FILE: config.usageLogFile,
    };
    if (config.webhookUrl) {
      env.WORKFLOW_ERROR_WEBHOOK_URL = config.webhookUrl;
    }

    if (action === "pr-intake") {
      const repo = String(params.repo || profile.repo || "").trim();
      const prNumber = String(params.prNumber || "").trim();
      if (!repo || !/^\d+$/.test(prNumber)) {
        throw new Error("PR Intake requires valid repo ('owner/repo') and numeric PR number.");
      }
      const args = [path.join(this.repoRoot, "scripts", "pr_intake.py"), repo, prNumber];
      if (params.strict) args.push("--strict");
      return {
        cmd: "python3",
        args,
        cwd: this.repoRoot,
        env,
        label: `PR Intake ${repo}#${prNumber}`,
        evidenceRunId: null,
      };
    }

    if (action === "security-scan") {
      const targetDir = String(params.targetDir || profile.feCwd || this.repoRoot).trim();
      const args = [path.join(this.repoRoot, "scripts", "security-check.sh")];
      if (params.staged) args.push("--staged");
      args.push(targetDir);
      return {
        cmd: "bash",
        args,
        cwd: this.repoRoot,
        env,
        label: `Security Scan (${params.staged ? "staged" : path.basename(targetDir)})`,
        evidenceRunId: null,
      };
    }

    if (action === "run-tests") {
      return {
        cmd: "bash",
        args: [
          "-lc",
          "python3 -m unittest discover -s tests -v && node --test tests/test_visual_verify.mjs tests/test_dashboard.mjs",
        ],
        cwd: this.repoRoot,
        env,
        label: "Full Automated Test Suite",
        evidenceRunId: null,
      };
    }

    if (action === "visual-verify-demo") {
      const runId = `demo-${Date.now()}`;
      const outDir = path.join(config.evidenceRoot, runId);
      return {
        cmd: "node",
        args: [
          path.join(this.repoRoot, "visual-verify", "src", "cli.mjs"),
          "demo",
          "--out-dir",
          outDir,
        ],
        cwd: this.repoRoot,
        env,
        label: "Visual Verify Full-Stack Local Demo",
        evidenceRunId: runId,
      };
    }

    if (action === "visual-verify-run") {
      const script = String(params.verifyScript || profile.verifyScript || "").trim();
      if (!script) {
        throw new Error("Visual Verify Run requires a verify script path in profile settings or params.");
      }
      const runId = `${profile.id}-${Date.now()}`;
      const outDir = path.join(config.evidenceRoot, runId);
      const args = [
        path.join(this.repoRoot, "visual-verify", "src", "cli.mjs"),
        "run",
        script,
        "--env-mode",
        profile.envMode,
        "--out-dir",
        outDir,
      ];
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

  startJob(action, params, config, profile) {
    const spec = this.buildCommand(action, params || {}, config, profile);
    const id = crypto.randomBytes(6).toString("hex");
    const startedAtMs = Date.now();
    const job = {
      id,
      action,
      label: spec.label,
      profileId: profile.id,
      status: "running",
      progress: 10,
      phase: "Starting",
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
      stdio: ["ignore", "pipe", "pipe"],
    });
    job.child = child;

    const wireStream = (streamObj, name) => {
      let buf = "";
      streamObj.on("data", (chunk) => {
        buf += chunk.toString("utf-8");
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() || "";
        for (const line of parts) {
          this._appendLog(job, name, line);
        }
      });
      streamObj.on("end", () => {
        if (buf.trim()) this._appendLog(job, name, buf);
      });
    };

    wireStream(child.stdout, "stdout");
    wireStream(child.stderr, "stderr");

    child.on("close", (code, signal) => {
      job.finishedAtMs = Date.now();
      job.finishedAt = new Date(job.finishedAtMs).toISOString();
      job.exitCode = code;
      if (job.status === "stopped") {
        job.phase = "Stopped by user";
      } else if (code === 0) {
        job.status = "passed";
        job.progress = 100;
        job.phase = "Completed";
      } else {
        job.status = "failed";
        job.progress = 100;
        job.phase = signal ? `Terminated (${signal})` : `Failed (exit ${code})`;
      }
      job.child = null;
      this._emit(job.id, "done", this._publicJob(job));
    });

    child.on("error", (err) => {
      this._appendLog(job, "stderr", `[ALERT] Spawn error: ${err.message}`);
      job.status = "failed";
      job.progress = 100;
      job.phase = "Spawn error";
      job.finishedAtMs = Date.now();
      job.finishedAt = new Date(job.finishedAtMs).toISOString();
      job.child = null;
      this._emit(job.id, "done", this._publicJob(job));
    });

    return this._publicJob(job);
  }

  stopJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.child && !job.child.killed) {
      job.status = "stopped";
      job.child.kill("SIGTERM");
      this._appendLog(job, "meta", "[STOP] Sent SIGTERM to running process.");
    }
    return this._publicJob(job);
  }
}
