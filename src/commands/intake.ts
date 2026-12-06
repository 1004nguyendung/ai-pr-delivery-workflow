/**
 * CLI handlers for Ticket Intake, PR Intake/Reply, OpenSpec, Scaffold, Security Scan & Usage Log.
 */

import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../console/config-store.js";
import {
  archiveOpenSpecChange,
  initOpenSpecLocal,
  listOpenSpecChanges,
  resolveOpenSpecRoot,
  scaffoldFromOpenSpecChange,
  validateOpenSpec,
} from "../openspec-bridge.js";
import { parseOpenSpec, renderVisualVerifyScript } from "../openspec-parser.js";
import {
  evaluatePrGates,
  fetchPrGraphql,
  formatPrReport,
  parsePrTarget,
  replyToReviewThread,
} from "../pr-intake.js";
import { scanDirectory, scanStagedDiff } from "../security-scan.js";
import {
  downloadBacklogAttachments,
  fetchBacklogTicket,
  formatTicketMarkdown,
  parseBacklogTarget,
  postBacklogComment,
  resolveBacklogApiKey,
} from "../ticket-intake.js";
import { appendUsageLog, defaultUsageLogPath, parseUsageLog } from "../usage-log.js";
import { expandHomePath } from "../utils/fs-utils.js";
import { emitFailureAutoLog, type CliFlags } from "./types.js";

export async function cmdTicket(positional: string[], flags: CliFlags): Promise<void> {
  const cfg = loadConfig();
  const target = parseBacklogTarget(positional[0], flags.space || cfg.integrations?.backlogSpaceHost);
  const apiKey = resolveBacklogApiKey(cfg);

  const commentFile = flags["comment-file"] ? expandHomePath(flags["comment-file"]) : "";
  const commentText = commentFile ? fs.readFileSync(commentFile, "utf-8") : flags.comment;
  if (commentText !== undefined) {
    if (!flags.json) {
      console.log(`[PHASE] Posting comment to ${target.issueKey} on ${target.spaceHost}`);
    }
    const posted = await postBacklogComment(target, apiKey, commentText);
    if (flags.json) {
      console.log(JSON.stringify(posted, null, 2));
    } else {
      console.log(`[PASS] Comment posted -> ${posted.url}`);
    }
    return;
  }

  if (!flags.json) {
    console.log(`[PHASE] Fetching ticket ${target.issueKey} from ${target.spaceHost}`);
  }
  const ticket = await fetchBacklogTicket(target, apiKey);
  const attachmentsDir = flags["attachments-dir"] ? expandHomePath(flags["attachments-dir"]) : "";
  if (attachmentsDir && ticket.attachments?.length) {
    if (!flags.json) {
      console.log(`[PHASE] Downloading ${ticket.attachments.length} attachment(s) -> ${attachmentsDir}`);
    }
    ticket.attachments = await downloadBacklogAttachments(target, apiKey, ticket.attachments, attachmentsDir);
    if (!flags.json) {
      for (const att of ticket.attachments) {
        if (att.skippedReason) {
          console.log(`[WARN] Skipped attachment '${att.name}': ${att.skippedReason}`);
        }
      }
    }
  }
  if (flags.json) {
    console.log(JSON.stringify(ticket, null, 2));
  } else {
    console.log("[PHASE] Rendering structured ticket context");
    if (cfg.language === "vi") {
      console.log(
        "[LANGUAGE: vi] User preference is Vietnamese. Write ALL chat outputs (Phase 0 Audit, Affected Apps Matrix notes, Q&A Table, Step 1 OpenSpec Summary, Checkpoint 1/2 prompts, and Final Summary) in clear Vietnamese."
      );
    }
    console.log(formatTicketMarkdown(ticket));
  }
}

export async function cmdIntake(positional: string[], flags: CliFlags): Promise<void> {
  const { owner, name, prNumber, hostname } = parsePrTarget(positional[0], positional[1]);
  if (!flags.json) {
    console.log(`[PHASE] Fetching GraphQL reviewThreads & CI status for ${owner}/${name}#${prNumber}`);
  }
  const prData = fetchPrGraphql(owner, name, prNumber, hostname);
  if (!flags.json) {
    console.log(`[PHASE] Evaluating PR hard gates for ${owner}/${name}#${prNumber}`);
  }
  const report = evaluatePrGates(prData);
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const cfg = loadConfig();
    if (cfg.language === "vi") {
      console.log(
        "[LANGUAGE: vi] User preference is Vietnamese. Write ALL chat outputs (Phase 0 Audit, PR Triage FIX/REFUTE table, Checkpoint 1/2 prompts, and Final Summary) in clear Vietnamese."
      );
    }
    console.log(formatPrReport(report));
  }
  if (flags.strict && !report.gatePassed) process.exit(1);
}

export async function cmdReply(flags: CliFlags): Promise<void> {
  const res = replyToReviewThread({
    threadId: flags["thread-id"] || "",
    body: flags.body || "",
    hostname: flags.hostname,
    resolve: Boolean(flags.resolve),
  });
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    const resolvedNote = res.resolved ? " (resolved)" : "";
    console.log(`[PASS] Replied to review thread${resolvedNote} -> ${res.url || res.id}`);
  }
}

export async function cmdSecurity(positional: string[], flags: CliFlags): Promise<void> {
  const target = positional[0] ? expandHomePath(positional[0]) : ".";
  if (!fs.existsSync(target)) {
    throw new Error(`Security scan target does not exist: ${target}`);
  }
  if (!flags.json) {
    console.log(`[PHASE] Running security hygiene scan (${flags.staged ? "staged" : "dir"}: ${target})`);
  }
  const res = flags.staged ? scanStagedDiff(target) : scanDirectory(target);
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    for (const f of res.findings) console.error(`[FAIL] Potential ${f.rule} detected in ${f.file}:${f.line}`);
    for (const ff of res.forbiddenFiles) console.error(`[FAIL] Forbidden secret/key/env file: ${ff}`);
  }
  if (!res.passed) {
    if (!flags.json) console.error("[BLOCKED] Security check failed.");
    await emitFailureAutoLog(
      flags,
      "security-scan",
      `Security check failed (${res.findings.length} secret(s), ${res.forbiddenFiles.length} forbidden file(s))`
    );
    process.exit(1);
  }
  if (!flags.json) {
    console.log("[PASS] Zero secret patterns or forbidden key/env files detected.");
  }
}

export async function cmdLog(flags: CliFlags): Promise<void> {
  const logFile = flags["log-file"] ? expandHomePath(flags["log-file"]) : defaultUsageLogPath();
  if (flags.summary) {
    if (!fs.existsSync(logFile)) throw new Error(`Usage log not found: ${logFile}`);
    const { summary } = parseUsageLog(fs.readFileSync(logFile, "utf-8"));
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`=== PR Delivery Usage Summary (${logFile}) ===`);
      console.log(`  Runs: ${summary.totalRuns} (PASS: ${summary.passRuns}, FAIL: ${summary.failRuns}, Rate: ${summary.passRatePct}%)`);
      console.log(`  Avg Time: ${summary.avgBaselineMin} min -> ${summary.avgActualMin} min (Saved: ${summary.totalTimeSavedMin} min / ${summary.timeSavedPct}%)`);
      console.log(`  Avg Automation: ${summary.avgAutomationPct}%`);
    }
    return;
  }
  const res = await appendUsageLog(
    {
      task: flags.task || "",
      type: flags.type || "FE",
      mode: flags.mode || "full",
      baselineMin: Number(flags["baseline-min"] ?? 0),
      durationMin: Number(flags["duration-min"] ?? 0),
      stepsAuto: flags["steps-auto"] !== undefined ? Number(flags["steps-auto"]) : null,
      status: flags.status || "PASS",
      note: flags.note || "",
    },
    logFile
  );
  console.log(`[LOGGED] ${res.timestamp} | ${flags.task} | STATUS=${String(flags.status || "PASS").toUpperCase()} -> ${res.logFile}`);
}

export async function cmdOpenSpec(positional: string[], flags: CliFlags): Promise<void> {
  const sub = positional[0] || "list";
  const changeId = positional[1] || null;
  const projectDir = flags.project ? expandHomePath(flags.project) : process.cwd();

  if (sub === "list") {
    const info = listOpenSpecChanges(projectDir);
    if (flags.json) {
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    if (!info.initialized) {
      console.log(`[INFO] No openspec/ directory found in ${info.projectDir}. Run 'pr-delivery openspec init-local'.`);
      return;
    }
    console.log(`OpenSpec Workspace: ${info.projectDir} (Main specs: ${info.mainSpecsCount})`);
    if (info.changes.length === 0) {
      console.log("  No active changes in openspec/changes/.");
      return;
    }
    for (const c of info.changes) {
      console.log(`  - ${c.id}: ${c.summary} | Tasks: ${c.tasks.done}/${c.tasks.total} (${c.tasks.pct}%) | Scenarios: ${c.scenariosCount}`);
    }
    return;
  }

  if (sub === "validate") {
    const resolved = resolveOpenSpecRoot(projectDir);
    if (!flags.json) {
      if (resolved.found && resolved.inheritedFromParent) {
        console.log(`[INFO] Resolved monorepo OpenSpec root: ${resolved.root}`);
      }
      console.log(`[PHASE] Running openspec validate --strict (${changeId || "all"})`);
    }
    const res = validateOpenSpec(projectDir, changeId);
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(res.raw || (res.passed ? "[PASS] OpenSpec strict validation passed." : "[FAIL] OpenSpec validation failed."));
    }
    if (!res.passed) process.exit(res.exitCode || 1);
    if (!flags.json) console.log("[PASS] OpenSpec strict validation passed.");
    return;
  }

  if (sub === "scaffold") {
    if (!changeId || !flags.out) {
      throw new Error("Usage: pr-delivery openspec scaffold <changeId> --out <verify.mjs> [--project <dir>]");
    }
    const res = scaffoldFromOpenSpecChange(projectDir, changeId, expandHomePath(flags.out));
    console.log(`[OK] Scaffolded ${res.scenariosCount} scenario(s) from OpenSpec change '${res.changeId}' -> ${res.outPath}`);
    return;
  }

  if (sub === "init-local") {
    const res = initOpenSpecLocal(projectDir);
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(
      res.alreadyInitialized
        ? `[OK] OpenSpec already initialized at ${res.openspecDir}`
        : `[OK] Initialized local-only OpenSpec at ${res.openspecDir} (--tools none)`
    );
    if (res.excludeSkippedTracked) {
      console.log("[OK] 'openspec/' is already tracked by Git; skipped .git/info/exclude so team changes stay visible.");
    } else if (res.excludePath) {
      console.log(
        res.excludeAdded
          ? `[OK] Added 'openspec/' to ${res.excludePath} (invisible to team, .gitignore untouched)`
          : `[OK] 'openspec/' already excluded in ${res.excludePath}`
      );
    }
    return;
  }

  if (sub === "archive") {
    if (!changeId) {
      throw new Error("Usage: pr-delivery openspec archive <changeId> [--project <dir>] [--skip-specs]");
    }
    if (!flags.json) console.log(`[PHASE] Archiving OpenSpec change '${changeId}'`);
    const res = archiveOpenSpecChange(projectDir, changeId, { skipSpecs: Boolean(flags["skip-specs"]) });
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(res.raw || (res.passed ? `[PASS] Archived OpenSpec change '${changeId}'.` : `[FAIL] Failed to archive '${changeId}'.`));
    }
    if (!res.passed) process.exit(res.exitCode || 1);
    if (!flags.json) console.log(`[PASS] OpenSpec change '${changeId}' archived.`);
    return;
  }

  throw new Error(`Unknown openspec subcommand '${sub}'. Expected: list | validate | scaffold | init-local | archive`);
}

export async function cmdScaffold(positional: string[], flags: CliFlags): Promise<void> {
  const specPath = positional[0] ? expandHomePath(positional[0]) : "";
  const outPath = flags.out ? expandHomePath(flags.out) : "";
  if (!specPath || !outPath) throw new Error("Usage: pr-delivery scaffold <spec.md> --out <verify.mjs>");
  const scenarios = parseOpenSpec(fs.readFileSync(specPath, "utf-8"));
  const code = renderVisualVerifyScript(scenarios, {
    specName: path.basename(specPath, path.extname(specPath)),
  });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, code, "utf-8");
  console.log(`[OK] Scaffolded ${scenarios.length} OpenSpec scenario(s) -> ${outPath}`);
}
