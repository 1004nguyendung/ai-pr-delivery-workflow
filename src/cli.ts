/**
 * Unified Single-Stack CLI for AI PR Delivery Workflow (`pr-delivery`).
 * Strict TypeScript + Node.js built-in `node:util` parseArgs.
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import type { Browser, Page } from "playwright-core";

import {
  defaultEvidenceRoot,
  expandHomePath,
  getActiveProfile,
  loadConfig,
  resolveProfileApp,
  resolveProfileApps,
} from "./console/config-store.js";
import { startConsoleServer } from "./console/server.js";
import {
  EnvOrchestrator,
  type EnvAppInput,
  type ValidatedEnvConfig,
} from "./env-orchestrator.js";
import {
  cleanupEvidenceDir,
  collectEvidenceArtifacts,
  evaluateUploadCleanupSafety,
  postEvidenceToGitHubPr,
  renderUploadedEvidenceMarkdown,
  uploadEvidenceToBacklog,
  uploadFilesToGitHubPrViaPlaywright,
  type BacklogEvidenceUploadResult,
} from "./evidence-uploader.js";
import {
  archiveOpenSpecChange,
  initOpenSpecLocal,
  listOpenSpecChanges,
  scaffoldFromOpenSpecChange,
  validateOpenSpec,
} from "./openspec-bridge.js";
import { parseOpenSpec, renderVisualVerifyScript } from "./openspec-parser.js";
import {
  evaluatePrGates,
  fetchPrGraphql,
  formatPrReport,
  parsePrTarget,
  replyToReviewThread,
} from "./pr-intake.js";
import { scanDirectory, scanStagedDiff } from "./security-scan.js";
import {
  downloadBacklogAttachments,
  fetchBacklogTicket,
  formatTicketMarkdown,
  parseBacklogTarget,
  postBacklogComment,
  resolveBacklogApiKey,
} from "./ticket-intake.js";
import { appendUsageLog, defaultUsageLogPath, parseUsageLog } from "./usage-log.js";
import { launchBrowser, loadRemappedStorageState, VisualVerifyDriver } from "./visual-driver.js";

const CLI_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  strict: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  staged: { type: "boolean", default: false },
  summary: { type: "boolean", default: false },
  headed: { type: "boolean", default: false },
  "require-api-calls": { type: "boolean", default: false },
  "allow-5xx": { type: "boolean", default: false },
  "allow-failed-ac": { type: "boolean", default: false },
  "allow-zero-ac": { type: "boolean", default: false },
  "allow-foreign-port": { type: "boolean", default: false },
  "skip-specs": { type: "boolean", default: false },
  resolve: { type: "boolean", default: false },
  "update-pr-body": { type: "boolean", default: false },
  cleanup: { type: "boolean", default: false },
  "env-mode": { type: "string" },
  "port-policy": { type: "string" },
  profile: { type: "string" },
  apps: { type: "string" },
  app: { type: "string", multiple: true },
  "ignore-origin": { type: "string" },
  ticket: { type: "string" },
  pr: { type: "string" },
  "github-auth": { type: "string" },
  "max-file-mb": { type: "string" },
  url: { type: "string" },
  "fe-url": { type: "string" },
  "be-url": { type: "string" },
  "fe-health-url": { type: "string" },
  "be-health-url": { type: "string" },
  "fe-cmd": { type: "string" },
  "fe-cwd": { type: "string" },
  "be-cmd": { type: "string" },
  "be-cwd": { type: "string" },
  "storage-state": { type: "string" },
  "out-dir": { type: "string" },
  out: { type: "string" },
  space: { type: "string" },
  comment: { type: "string" },
  "comment-file": { type: "string" },
  "attachments-dir": { type: "string" },
  "thread-id": { type: "string" },
  body: { type: "string" },
  hostname: { type: "string" },
  project: { type: "string" },
  port: { type: "string" },
  "log-file": { type: "string" },
  "auto-log-task": { type: "string" },
  task: { type: "string" },
  type: { type: "string" },
  mode: { type: "string" },
  "baseline-min": { type: "string" },
  "duration-min": { type: "string" },
  "steps-auto": { type: "string" },
  status: { type: "string" },
  note: { type: "string" },
} satisfies NonNullable<ParseArgsConfig["options"]>;

type CliFlags = {
  help?: boolean;
  strict?: boolean;
  json?: boolean;
  staged?: boolean;
  summary?: boolean;
  headed?: boolean;
  "require-api-calls"?: boolean;
  "allow-5xx"?: boolean;
  "allow-failed-ac"?: boolean;
  "allow-zero-ac"?: boolean;
  "allow-foreign-port"?: boolean;
  "skip-specs"?: boolean;
  resolve?: boolean;
  "update-pr-body"?: boolean;
  cleanup?: boolean;
  "env-mode"?: string;
  "port-policy"?: string;
  profile?: string;
  apps?: string;
  app?: string[];
  "ignore-origin"?: string;
  ticket?: string;
  pr?: string;
  "github-auth"?: string;
  "max-file-mb"?: string;
  url?: string;
  "fe-url"?: string;
  "be-url"?: string;
  "fe-health-url"?: string;
  "be-health-url"?: string;
  "fe-cmd"?: string;
  "fe-cwd"?: string;
  "be-cmd"?: string;
  "be-cwd"?: string;
  "storage-state"?: string;
  "out-dir"?: string;
  out?: string;
  space?: string;
  comment?: string;
  "comment-file"?: string;
  "attachments-dir"?: string;
  "thread-id"?: string;
  body?: string;
  hostname?: string;
  project?: string;
  port?: string;
  "log-file"?: string;
  "auto-log-task"?: string;
  task?: string;
  type?: string;
  mode?: string;
  "baseline-min"?: string;
  "duration-min"?: string;
  "steps-auto"?: string;
  status?: string;
  note?: string;
};

interface VerifyScriptModule {
  title?: string;
  run: (page: Page, driver: VisualVerifyDriver, env: ValidatedEnvConfig) => Promise<void>;
}

function printHelp(): void {
  console.log(`pr-delivery — Unified Ticket-to-PR Delivery CLI (TypeScript / Node.js ESM)

Usage:
  pr-delivery ticket <BACKLOG_URL | ISSUE_KEY> [--space <host>] [--attachments-dir <dir>] [--comment "<text>" | --comment-file <path>] [--json]
  pr-delivery intake <PR_URL | owner/repo pr_number> [--strict] [--json]
  pr-delivery reply --thread-id <PRRT_...> --body "<text>" [--resolve] [--hostname <ghes-host>] [--json]
  pr-delivery verify <script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> \\
    [--url <domain> | --fe-url <http://localhost:PORT> --be-url <BE_URL>] \\
    [--apps <advertiser,publisher,admin> [--profile <id>]] [--app <id>=<url> ...] \\
    [--port-policy <strict|ephemeral|replace>] [--allow-foreign-port] \\
    [--fe-cmd "<cmd>" --fe-cwd <dir>] [--be-cmd "<cmd>" --be-cwd <dir>] \\
    [--storage-state <site.auth.json>] [--ignore-origin <csv-origins>] \\
    [--require-api-calls] [--allow-5xx] [--allow-failed-ac] [--allow-zero-ac] [--auto-log-task <ref>] [--out-dir <dir>] [--headed]
  pr-delivery upload <evidence-dir> [--ticket <BACKLOG_URL | KEY>] [--pr <PR_URL | owner/repo#num>] \\
    [--github-auth <github.auth.json>] [--max-file-mb <n>] [--update-pr-body] [--cleanup] [--headed] [--json]
  pr-delivery openspec <list|validate|scaffold|init-local|archive> [changeId] [--project <dir>] [--out <verify.mjs>] [--skip-specs] [--json]
  pr-delivery scaffold <spec.md> --out <verify.mjs>
  pr-delivery auth-save --url <login-url> --out <site.auth.json>
  pr-delivery security [--staged] [--json] [--auto-log-task <ref>] [dir]
  pr-delivery log --summary [--json] [--log-file <path>]
  pr-delivery log --task <ref> --type <FE|BE|FULLSTACK> --mode <mode> \\
    --baseline-min <n> --duration-min <n> --steps-auto <0-10> --status <PASS|FAIL> --note "<text>"
  pr-delivery console [--port 4310]`);
}

async function emitAutoLog(
  flags: CliFlags,
  mode: string,
  status: "PASS" | "FAIL",
  note: string,
  elapsedMs?: number
): Promise<void> {
  const taskRef = String(flags["auto-log-task"] || process.env.PR_DELIVERY_AUTO_LOG_TASK || "").trim();
  if (!taskRef) return;
  const computedMin =
    flags["duration-min"] !== undefined
      ? Number(flags["duration-min"])
      : elapsedMs !== undefined
        ? Math.max(0.1, Math.round((elapsedMs / 60000) * 10) / 10)
        : 0;
  try {
    await appendUsageLog(
      {
        task: taskRef,
        type: flags.type || "FULLSTACK",
        mode,
        baselineMin: Number(flags["baseline-min"] ?? 0),
        durationMin: computedMin,
        stepsAuto: Number(flags["steps-auto"] ?? 9),
        status,
        note,
      },
      flags["log-file"] ? expandHomePath(flags["log-file"]) : defaultUsageLogPath()
    );
  } catch (err) {
    console.error(`[WARN] Failed to auto-log ${status}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function emitFailureAutoLog(flags: CliFlags, mode: string, note: string, elapsedMs?: number): Promise<void> {
  return emitAutoLog(flags, mode, "FAIL", note, elapsedMs);
}

async function cmdTicket(positional: string[], flags: CliFlags): Promise<void> {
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
    console.log(formatTicketMarkdown(ticket));
  }
}

async function cmdIntake(positional: string[], flags: CliFlags): Promise<void> {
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
    console.log(formatPrReport(report));
  }
  if (flags.strict && !report.gatePassed) process.exit(1);
}

async function cmdReply(flags: CliFlags): Promise<void> {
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

async function cmdSecurity(positional: string[], flags: CliFlags): Promise<void> {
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

async function cmdLog(flags: CliFlags): Promise<void> {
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
      stepsAuto: Number(flags["steps-auto"] ?? 9),
      status: flags.status || "PASS",
      note: flags.note || "",
    },
    logFile
  );
  console.log(`[LOGGED] ${res.timestamp} | ${flags.task} | STATUS=${String(flags.status || "PASS").toUpperCase()} -> ${res.logFile}`);
}

async function cmdOpenSpec(positional: string[], flags: CliFlags): Promise<void> {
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
    if (!flags.json) {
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
    if (!flags.json) {
      console.log(`[PHASE] Archiving OpenSpec change '${changeId}'`);
    }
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

async function cmdScaffold(positional: string[], flags: CliFlags): Promise<void> {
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

export interface AuthStorageStateSnapshot {
  cookies?: Array<{ name: string; value: string; domain?: string; path?: string }>;
  origins?: Array<{ origin: string; localStorage?: Array<{ name: string; value: string }> }>;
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

export function writeFileAtomicSync(targetPath: string, content: string, mode = 0o600): void {
  const absTarget = path.resolve(targetPath);
  const dir = path.dirname(absTarget);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(absTarget)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf-8", mode });
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // best-effort on Windows
    }
    fs.renameSync(tmpPath, absTarget);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

async function cmdAuthSave(flags: CliFlags): Promise<void> {
  if (!flags.url || !flags.out) throw new Error("Usage: pr-delivery auth-save --url <login-url> --out <site.auth.json>");
  const absOut = path.resolve(expandHomePath(flags.out));
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  const saveState = async (): Promise<void> => {
    const state = await context.storageState();
    writeFileAtomicSync(absOut, JSON.stringify(state, null, 2) + "\n", 0o600);
  };

  try {
    console.log(`[PHASE] Opening login browser at ${flags.url}`);
    await page.goto(flags.url, { waitUntil: "domcontentloaded" });
    if (process.stdin.isTTY) {
      console.log("[AUTH] Complete login manually, then press ENTER here to save storageState...");
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await new Promise<void>((resolve) =>
        rl.question("", () => {
          rl.close();
          resolve();
        })
      );
      await saveState();
    } else {
      await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
      const baselineUrl = page.url();
      const baselineState = await context.storageState().catch(() => ({ cookies: [], origins: [] }));

      console.log("[PHASE] Complete login in the browser window, then close the browser window to finish saving.");
      let polling = false;
      let latestValidState: AuthStorageStateSnapshot | null = null;
      const pollState = async (): Promise<void> => {
        if (polling || page.isClosed()) return;
        polling = true;
        try {
          const currentUrl = page.url();
          const current = await context.storageState();
          if (
            hasAuthStateProgressed({
              baseline: baselineState,
              current,
              baselineUrl,
              currentUrl,
            })
          ) {
            latestValidState = current;
          }
        } catch {
          // page may be navigating or closing
        } finally {
          polling = false;
        }
      };
      page.on("load", () => void pollState());
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) void pollState();
      });
      const interval = setInterval(() => void pollState(), 350);
      try {
        await new Promise<void>((resolve) => {
          page.once("close", () => resolve());
          browser.once("disconnected", () => resolve());
        });
      } finally {
        clearInterval(interval);
      }
      if (!latestValidState) {
        const preservedNote = fs.existsSync(absOut) ? ` Existing file at ${absOut} was left untouched.` : "";
        throw new Error(
          `[AUTH] Browser closed before login completed (no authenticated session change detected).${preservedNote}`
        );
      }
      writeFileAtomicSync(absOut, JSON.stringify(latestValidState, null, 2) + "\n", 0o600);
    }
    console.log(`[PASS] Saved authenticated session -> ${absOut} (mode 0600, gitignored)`);
  } finally {
    try {
      await browser.close();
    } catch {
      // already disconnected
    }
  }
}

function parseCsvOrigins(raw: string | undefined): string[] {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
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

async function cmdVerify(positional: string[], flags: CliFlags): Promise<void> {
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

  const effectiveBeUrl = flags["be-url"] || (requestedAppIds.length > 0 ? activeProfile?.beUrl : undefined);
  const effectiveBeHealthUrl = flags["be-health-url"] || (requestedAppIds.length > 0 ? activeProfile?.beHealthUrl : undefined);
  const effectiveBeCmd = flags["be-cmd"] || (requestedAppIds.length > 0 ? activeProfile?.beCmd : undefined);
  const effectiveBeCwd = flags["be-cwd"]
    ? expandHomePath(flags["be-cwd"])
    : requestedAppIds.length > 0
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
    ...(resolvedAppInputs.length > 0 ? { apps: resolvedAppInputs } : {}),
    portPolicy: flags["port-policy"] || (requestedAppIds.length > 0 ? activeProfile?.portPolicy : undefined) || "strict",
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

async function cmdUpload(positional: string[], flags: CliFlags): Promise<void> {
  const runDir = positional[0];
  if (!runDir) {
    throw new Error(
      "Usage: pr-delivery upload <evidence-dir> [--ticket <BACKLOG_URL|KEY>] [--pr <PR_URL|owner/repo#num>] [--github-auth <path>] [--update-pr-body] [--cleanup]"
    );
  }
  const ticketRef = String(flags.ticket || "").trim();
  const prRef = String(flags.pr || "").trim();
  if (!ticketRef && !prRef) {
    throw new Error("Specify at least one upload destination: --ticket <BACKLOG_URL|KEY> and/or --pr <PR_URL|owner/repo#num>.");
  }

  const maxFileBytes = flags["max-file-mb"]
    ? (() => {
        const mb = Number(flags["max-file-mb"]);
        if (!Number.isFinite(mb) || mb <= 0) {
          throw new Error(`Invalid --max-file-mb '${flags["max-file-mb"]}'. Expected a positive number.`);
        }
        return Math.round(mb * 1024 * 1024);
      })()
    : undefined;

  const cfg = loadConfig();
  const evidence = collectEvidenceArtifacts(runDir);
  const prTarget = prRef ? parsePrTarget(prRef) : null;
  const prUrl = prTarget
    ? `https://${prTarget.hostname || "github.com"}/${prTarget.owner}/${prTarget.name}/pull/${prTarget.prNumber}`
    : "";

  let activeBrowser: Browser | null = null;
  let signalCleaning = false;
  const handleSignal = (sig: NodeJS.Signals): void => {
    if (signalCleaning) return;
    signalCleaning = true;
    console.error(`[STOP] Received ${sig}; closing Playwright upload browser...`);
    Promise.resolve()
      .then(async () => {
        if (activeBrowser) {
          try {
            await activeBrowser.close();
          } catch {
            // best-effort close
          }
        }
      })
      .finally(() => {
        process.exit(sig === "SIGINT" ? 130 : 143);
      });
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    let backlogResult: BacklogEvidenceUploadResult | null = null;
    if (ticketRef) {
      const target = parseBacklogTarget(ticketRef, flags.space || cfg.integrations?.backlogSpaceHost);
      const apiKey = resolveBacklogApiKey(cfg);
      if (!flags.json) {
        console.log(`[PHASE] Uploading evidence attachments to Backlog ticket ${target.issueKey}`);
      }
      backlogResult = await uploadEvidenceToBacklog({
        runDir: evidence.runDir,
        target,
        apiKey,
        prUrl,
        ...(maxFileBytes ? { maxFileBytes } : {}),
      });
      if (!flags.json) {
        console.log(
          `[OK] Backlog uploaded ${backlogResult.uploaded.length} file(s) -> ${backlogResult.commentUrl}`
        );
        for (const s of backlogResult.skipped) {
          console.log(`[WARN] Backlog skipped ${s.file}: ${s.reason}`);
        }
      }
    }

    let githubResult: {
      prUrl: string;
      mode: "comment" | "pr-body";
      uploadedCount: number;
      uploadedUrls: Record<string, string>;
      skipped: Array<{ file: string; reason: string }>;
      output: string;
    } | null = null;

    if (prTarget) {
      const explicitAuth = expandHomePath(flags["github-auth"]);
      const configuredAuth = expandHomePath(process.env.PR_DELIVERY_GITHUB_AUTH || cfg.integrations?.githubAuthState);
      if (!explicitAuth && configuredAuth && !fs.existsSync(configuredAuth) && !flags.json) {
        console.log(
          `[WARN] Configured GitHub auth state not found at '${configuredAuth}'; skipping inline PR media upload.`
        );
      }
      const authPath = explicitAuth || (configuredAuth && fs.existsSync(configuredAuth) ? configuredAuth : "");

      let uploadedUrls: Record<string, string> = {};
      let skipped: Array<{ file: string; reason: string }> = [];

      if (authPath) {
        const filesToUpload = [...evidence.screenshots, ...(evidence.videoFile ? [evidence.videoFile] : [])];
        if (!flags.json) {
          console.log(`[PHASE] Uploading ${filesToUpload.length} inline asset(s) to GitHub PR ${prUrl}`);
        }
        const assetRes = await uploadFilesToGitHubPrViaPlaywright({
          prUrl,
          runDir: evidence.runDir,
          files: filesToUpload,
          storageStatePath: authPath,
          headed: Boolean(flags.headed),
          ...(maxFileBytes ? { maxFileBytes } : {}),
          onBrowserLaunch: (b) => {
            activeBrowser = b;
          },
        });
        uploadedUrls = assetRes.uploadedUrls;
        skipped = assetRes.skipped;
        if (!flags.json) {
          console.log(`[OK] GitHub uploaded ${Object.keys(uploadedUrls).length} inline asset(s)`);
          for (const s of skipped) {
            console.log(`[WARN] GitHub skipped ${s.file}: ${s.reason}`);
          }
        }
      }

      const prMarkdown = renderUploadedEvidenceMarkdown({
        evidence,
        uploadedUrls,
        backlogCommentUrl: backlogResult?.commentUrl || "",
        target: "github",
      });

      if (!flags.cleanup && (Object.keys(uploadedUrls).length > 0 || Boolean(backlogResult?.commentUrl))) {
        fs.writeFileSync(path.join(evidence.runDir, "evidence-table.md"), prMarkdown, "utf-8");
      }

      if (!flags.json) {
        console.log(
          `[PHASE] Posting evidence table to GitHub PR ${prTarget.owner}/${prTarget.name}#${prTarget.prNumber} (${flags["update-pr-body"] ? "pr-body" : "comment"})`
        );
      }
      const posted = postEvidenceToGitHubPr({
        prTarget,
        markdown: prMarkdown,
        updatePrBody: Boolean(flags["update-pr-body"]),
      });
      githubResult = {
        prUrl,
        mode: posted.mode,
        uploadedCount: Object.keys(uploadedUrls).length,
        uploadedUrls,
        skipped,
        output: posted.output,
      };
    }

    let cleanedUp = false;
    let cleanupSkippedReason: string | null = null;
    if (flags.cleanup) {
      const cleanupSafety = evaluateUploadCleanupSafety({
        evidence,
        backlogResult,
        githubResult,
      });
      if (!cleanupSafety.allowed) {
        cleanupSkippedReason = cleanupSafety.reason;
        if (!flags.json) {
          console.log(`[WARN] ${cleanupSafety.reason} Local folder preserved at ${evidence.runDir}`);
        }
      } else {
        if (!flags.json) {
          console.log(`[PHASE] Cleaning up local evidence folder ${evidence.runDir}`);
        }
        cleanupEvidenceDir(evidence.runDir, cfg.evidenceRoot);
        cleanedUp = true;
      }
    }

    const summary = {
      runDir: evidence.runDir,
      backlog: backlogResult,
      github: githubResult,
      cleanedUp,
      ...(cleanupSkippedReason ? { cleanupSkippedReason } : {}),
    };

    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`[PASS] Evidence upload completed${cleanedUp ? " and local folder cleaned up" : ""}!`);
      if (backlogResult) console.log("  Backlog:", backlogResult.commentUrl);
      if (githubResult) console.log("  GitHub PR:", githubResult.output || githubResult.prUrl);
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  }
}

export async function runCli(argv = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: CLI_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const flags = values as CliFlags;
  const cmd = positionals[0];
  const rest = positionals.slice(1);

  if (!cmd || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "ticket") return cmdTicket(rest, flags);
  if (cmd === "intake") return cmdIntake(rest, flags);
  if (cmd === "reply") return cmdReply(flags);
  if (cmd === "openspec") return cmdOpenSpec(rest, flags);
  if (cmd === "security") return cmdSecurity(rest, flags);
  if (cmd === "log") return cmdLog(flags);
  if (cmd === "scaffold") return cmdScaffold(rest, flags);
  if (cmd === "auth-save") return cmdAuthSave(flags);
  if (cmd === "verify") return cmdVerify(rest, flags);
  if (cmd === "upload") return cmdUpload(rest, flags);
  if (cmd === "console") {
    const rawPort = flags.port ?? process.env.PORT ?? "4310";
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid --port '${rawPort}'. Expected an integer between 1 and 65535.`);
    }
    startConsoleServer(port);
    return;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'pr-delivery --help'.`);
}
