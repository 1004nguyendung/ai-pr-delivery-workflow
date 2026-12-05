#!/usr/bin/env node
/**
 * Unified Single-Stack CLI for AI PR Delivery Workflow (`pr-delivery`).
 * Uses Node.js built-in `node:util` parseArgs (handles negative numbers & edge cases cleanly).
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { loadConfig } from "../src/console/config-store.mjs";
import { startConsoleServer } from "../src/console/server.mjs";
import { EnvOrchestrator } from "../src/env-orchestrator.mjs";
import { initOpenSpecLocal, listOpenSpecChanges, scaffoldFromOpenSpecChange, validateOpenSpec } from "../src/openspec-bridge.mjs";
import { parseOpenSpec, renderVisualVerifyScript } from "../src/openspec-parser.mjs";
import { evaluatePrGates, fetchPrGraphql, formatPrReport, parsePrTarget } from "../src/pr-intake.mjs";
import { scanDirectory, scanStagedDiff } from "../src/security-scan.mjs";
import { fetchBacklogTicket, formatTicketMarkdown, parseBacklogTarget, resolveBacklogApiKey } from "../src/ticket-intake.mjs";
import { appendUsageLog, defaultUsageLogPath, parseUsageLog } from "../src/usage-log.mjs";
import { launchBrowser, VisualVerifyDriver } from "../src/visual-driver.mjs";

const CLI_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  strict: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  staged: { type: "boolean", default: false },
  summary: { type: "boolean", default: false },
  headed: { type: "boolean", default: false },
  "require-api-calls": { type: "boolean", default: false },
  "env-mode": { type: "string" },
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
  project: { type: "string" },
  port: { type: "string" },
  "log-file": { type: "string" },
  task: { type: "string" },
  type: { type: "string" },
  mode: { type: "string" },
  "baseline-min": { type: "string" },
  "duration-min": { type: "string" },
  "steps-auto": { type: "string" },
  status: { type: "string" },
  note: { type: "string" },
};

function printHelp() {
  console.log(`pr-delivery — Unified AI PR Delivery CLI (Node.js ESM)

Usage:
  pr-delivery ticket <BACKLOG_URL | ISSUE_KEY> [--space <host>] [--json]
  pr-delivery intake <PR_URL | owner/repo pr_number> [--strict] [--json]
  pr-delivery verify <script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> \\
    [--url <domain> | --fe-url <http://localhost:PORT> --be-url <BE_URL>] \\
    [--fe-cmd "<cmd>" --fe-cwd <dir>] [--be-cmd "<cmd>" --be-cwd <dir>] \\
    [--storage-state <site.auth.json>] [--require-api-calls] --out-dir <dir> [--headed]
  pr-delivery openspec <list|validate|scaffold|init-local> [changeId] [--project <dir>] [--out <verify.mjs>] [--json]
  pr-delivery scaffold <spec.md> --out <verify.mjs>
  pr-delivery auth-save --url <login-url> --out <site.auth.json>
  pr-delivery security [--staged] [dir]
  pr-delivery log --summary [--json] [--log-file <path>]
  pr-delivery log --task <ref> --type <FE|BE|FULLSTACK> --mode <mode> \\
    --baseline-min <n> --duration-min <n> --steps-auto <0-10> --status <PASS|FAIL> --note "<text>"
  pr-delivery console [--port 4310]`);
}

async function cmdTicket(positional, flags) {
  const cfg = loadConfig();
  const target = parseBacklogTarget(positional[0], flags.space || cfg.integrations?.backlogSpaceHost);
  const apiKey = resolveBacklogApiKey(cfg);
  if (!flags.json) {
    console.log(`[PHASE] Fetching ticket ${target.issueKey} from ${target.spaceHost}`);
  }
  const ticket = await fetchBacklogTicket(target, apiKey);
  if (flags.json) {
    console.log(JSON.stringify(ticket, null, 2));
  } else {
    console.log(formatTicketMarkdown(ticket));
  }
}

async function cmdIntake(positional, flags) {
  const { owner, name, prNumber } = parsePrTarget(positional[0], positional[1]);
  console.log(`[PHASE] Fetching GraphQL reviewThreads & CI status for ${owner}/${name}#${prNumber}`);
  const prData = fetchPrGraphql(owner, name, prNumber);
  const report = evaluatePrGates(prData);
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatPrReport(report));
  }
  if (flags.strict && !report.gatePassed) process.exit(1);
}

async function cmdSecurity(positional, flags) {
  const target = positional[0] || ".";
  if (!fs.existsSync(target)) {
    throw new Error(`Security scan target does not exist: ${target}`);
  }
  console.log(`[PHASE] Running security hygiene scan (${flags.staged ? "staged" : "dir"}: ${target})`);
  const res = flags.staged ? scanStagedDiff(target) : scanDirectory(target);
  for (const f of res.findings) console.error(`[FAIL] Potential ${f.rule} detected in ${f.file}:${f.line}`);
  for (const ff of res.forbiddenFiles) console.error(`[FAIL] Forbidden secret/key/env file: ${ff}`);
  if (!res.passed) {
    console.error("[BLOCKED] Security check failed.");
    process.exit(1);
  }
  console.log("[PASS] Zero secret patterns or forbidden key/env files detected.");
}

async function cmdLog(flags) {
  const logFile = flags["log-file"] || defaultUsageLogPath();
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

async function cmdOpenSpec(positional, flags) {
  const sub = positional[0] || "list";
  const changeId = positional[1] || null;
  const projectDir = flags.project || process.cwd();

  if (sub === "list") {
    const info = listOpenSpecChanges(projectDir);
    if (flags.json) {
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    if (!info.initialized) {
      console.log(`[INFO] No openspec/ directory found in ${info.projectDir}. Run 'npx openspec init'.`);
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
    console.log(`[PHASE] Running openspec validate --strict (${changeId || "all"})`);
    const res = validateOpenSpec(projectDir, changeId);
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(res.raw || (res.passed ? "[PASS] OpenSpec strict validation passed." : "[FAIL] OpenSpec validation failed."));
    }
    if (!res.passed) process.exit(res.exitCode || 1);
    console.log("[PASS] OpenSpec strict validation passed.");
    return;
  }

  if (sub === "scaffold") {
    if (!changeId || !flags.out) {
      throw new Error("Usage: pr-delivery openspec scaffold <changeId> --out <verify.mjs> [--project <dir>]");
    }
    const res = scaffoldFromOpenSpecChange(projectDir, changeId, flags.out);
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
    if (res.excludePath) {
      console.log(
        res.excludeAdded
          ? `[OK] Added 'openspec/' to ${res.excludePath} (invisible to team, .gitignore untouched)`
          : `[OK] 'openspec/' already excluded in ${res.excludePath}`
      );
    }
    return;
  }

  throw new Error(`Unknown openspec subcommand '${sub}'. Expected: list | validate | scaffold | init-local`);
}

async function cmdScaffold(positional, flags) {
  const specPath = positional[0];
  const outPath = flags.out;
  if (!specPath || !outPath) throw new Error("Usage: pr-delivery scaffold <spec.md> --out <verify.mjs>");
  const scenarios = parseOpenSpec(fs.readFileSync(specPath, "utf-8"));
  const code = renderVisualVerifyScript(scenarios, {
    specName: path.basename(specPath, path.extname(specPath)),
  });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, code, "utf-8");
  console.log(`[OK] Scaffolded ${scenarios.length} OpenSpec scenario(s) -> ${outPath}`);
}

async function cmdAuthSave(flags) {
  if (!flags.url || !flags.out) throw new Error("Usage: pr-delivery auth-save --url <login-url> --out <site.auth.json>");
  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(flags.url, { waitUntil: "domcontentloaded" });
    console.log(`[AUTH] Browser opened at ${flags.url}`);
    console.log("[AUTH] Complete login manually, then press ENTER here to save storageState...");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await new Promise((resolve) => rl.question("", () => { rl.close(); resolve(); }));
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    await context.storageState({ path: flags.out });
    console.log(`[OK] Saved authenticated session -> ${flags.out} (gitignored)`);
  } finally {
    await browser.close();
  }
}

async function cmdVerify(positional, flags) {
  const scriptPath = positional[0];
  if (!scriptPath) throw new Error("Usage: pr-delivery verify <script.mjs> --env-mode <mode> ...");
  const absScript = path.resolve(scriptPath);
  if (!fs.existsSync(absScript)) throw new Error(`Verify script not found: ${absScript}`);

  const envMode = flags["env-mode"];
  if (!envMode) throw new Error("--env-mode is required (deployed | fe-local-be-dev | fullstack-local).");

  const orchestrator = new EnvOrchestrator({
    envMode,
    feUrl: flags["fe-url"] || flags.url,
    beUrl: flags["be-url"],
    feHealthUrl: flags["fe-health-url"],
    beHealthUrl: flags["be-health-url"],
    feCmd: flags["fe-cmd"],
    feCwd: flags["fe-cwd"],
    beCmd: flags["be-cmd"],
    beCwd: flags["be-cwd"],
  });

  const outDir = flags["out-dir"] || "/tmp/pr-delivery-evidence/run";
  const storageState = flags["storage-state"];
  if (storageState && !fs.existsSync(storageState)) {
    throw new Error(`Storage state not found: ${storageState}. Run 'pr-delivery auth-save' first.`);
  }

  const mod = await import(pathToFileURL(absScript).href);
  if (typeof mod.run !== "function") {
    throw new Error(`Script ${absScript} must export 'async function run(page, driver, env)'.`);
  }

  try {
    console.log(`[PHASE] Checking real target environment (${envMode})`);
    const envMeta = await orchestrator.prepare();
    console.log("[PHASE] Launching Playwright visual verification recorder");
    const playwright = await import("playwright-core");
    const browser = await launchBrowser(playwright, { headless: !flags.headed });
    const viewport = { width: 1280, height: 720 };
    const ctxOpts = { viewport, recordVideo: { dir: outDir, size: viewport } };
    if (storageState) ctxOpts.storageState = storageState;
    const context = await browser.newContext(ctxOpts);
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir,
      title: mod.title || path.basename(absScript),
      viewport,
      envMeta,
    });
    try {
      await driver.init();
      await mod.run(page, driver, envMeta);
      const result = await driver.finalize(context, {
        requireApiCalls: Boolean(flags["require-api-calls"]),
      });
      console.log("[PASS] Real-environment visual verification completed!");
      console.log("  Video:", result.videoPath);
      console.log("  Network Proof:", result.networkProofPath, `(${result.networkAudit.totalApiCalls} API calls)`);
      console.log("  Evidence Table:", result.tablePath);
    } finally {
      await browser.close();
    }
  } finally {
    await orchestrator.teardown();
  }
}

async function main() {
  const { values: flags, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: CLI_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const cmd = positionals[0];
  const rest = positionals.slice(1);

  if (!cmd || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "ticket") return cmdTicket(rest, flags);
  if (cmd === "intake") return cmdIntake(rest, flags);
  if (cmd === "openspec") return cmdOpenSpec(rest, flags);
  if (cmd === "security") return cmdSecurity(rest, flags);
  if (cmd === "log") return cmdLog(flags);
  if (cmd === "scaffold") return cmdScaffold(rest, flags);
  if (cmd === "auth-save") return cmdAuthSave(flags);
  if (cmd === "verify") return cmdVerify(rest, flags);
  if (cmd === "console") return startConsoleServer(Number(flags.port || process.env.PORT || 4310));

  throw new Error(`Unknown command '${cmd}'. Run 'pr-delivery --help'.`);
}

main().catch((err) => {
  console.error(`[ALERT] ${err.message}`);
  process.exit(1);
});
