#!/usr/bin/env node
/**
 * Unified Single-Stack CLI for AI PR Delivery Workflow (`pr-delivery`).
 *
 * Commands:
 *   pr-delivery intake <owner/repo> <pr_number> [--strict] [--json]
 *   pr-delivery verify <script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> ...
 *   pr-delivery scaffold <spec.md> --out <verify.mjs>
 *   pr-delivery auth-save --url <login-url> --out <site.auth.json>
 *   pr-delivery security [--staged] [dir]
 *   pr-delivery log [--summary [--json] | --task ... --type ... --status ...]
 *   pr-delivery console [--port 4310]
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

import { startConsoleServer } from "../src/console/server.mjs";
import { EnvOrchestrator } from "../src/env-orchestrator.mjs";
import { parseOpenSpec, renderVisualVerifyScript } from "../src/openspec-parser.mjs";
import { evaluatePrGates, fetchPrGraphql, formatPrReport, parseRepo } from "../src/pr-intake.mjs";
import { scanDirectory, scanStagedDiff } from "../src/security-scan.mjs";
import { appendUsageLog, defaultUsageLogPath, parseUsageLog } from "../src/usage-log.mjs";
import { launchBrowser, VisualVerifyDriver } from "../src/visual-driver.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`pr-delivery — Unified AI PR Delivery CLI (Node.js ESM)

Usage:
  pr-delivery intake <owner/repo> <pr_number> [--strict] [--json]
  pr-delivery verify <script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> \\
    [--url <domain> | --fe-url <http://localhost:PORT> --be-url <BE_URL>] \\
    [--fe-cmd "<cmd>" --fe-cwd <dir>] [--be-cmd "<cmd>" --be-cwd <dir>] \\
    [--storage-state <site.auth.json>] --out-dir <dir> [--headed]
  pr-delivery scaffold <spec.md> --out <verify.mjs>
  pr-delivery auth-save --url <login-url> --out <site.auth.json>
  pr-delivery security [--staged] [dir]
  pr-delivery log --summary [--json] [--log-file <path>]
  pr-delivery log --task <ref> --type <FE|BE|FULLSTACK> --mode <mode> \\
    --baseline-min <n> --duration-min <n> --steps-auto <0-10> --status <PASS|FAIL> --note "<text>"
  pr-delivery console [--port 4310]`);
}

async function cmdIntake(positional, flags) {
  const repo = positional[0];
  const prNumber = Number(positional[1]);
  if (!repo || !Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error("Usage: pr-delivery intake <owner/repo> <pr_number> [--strict] [--json]");
  }
  console.log("[PHASE] Fetching PR GraphQL reviewThreads & CI status");
  const { owner, name } = parseRepo(repo);
  const prData = fetchPrGraphql(owner, name, prNumber);
  const report = evaluatePrGates(prData);
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatPrReport(report));
  }
  if (flags.strict && !report.gatePassed) {
    process.exit(1);
  }
}

async function cmdSecurity(positional, flags) {
  const target = positional[0] || ".";
  console.log(`[PHASE] Running security hygiene scan (${flags.staged ? "staged" : "dir"}: ${target})`);
  const res = flags.staged ? scanStagedDiff(target) : scanDirectory(target);
  for (const f of res.findings) {
    console.error(`[FAIL] Potential ${f.rule} detected in ${f.file}:${f.line}`);
  }
  for (const ff of res.forbiddenFiles) {
    console.error(`[FAIL] Forbidden secret/key/env file: ${ff}`);
  }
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

async function cmdScaffold(positional, flags) {
  const specPath = positional[0];
  const outPath = flags.out;
  if (!specPath || !outPath) {
    throw new Error("Usage: pr-delivery scaffold <spec.md> --out <verify.mjs>");
  }
  const scenarios = parseOpenSpec(fs.readFileSync(specPath, "utf-8"));
  const code = renderVisualVerifyScript(scenarios, {
    specName: path.basename(specPath, path.extname(specPath)),
  });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, code, "utf-8");
  console.log(`[OK] Scaffolded ${scenarios.length} OpenSpec scenario(s) -> ${outPath}`);
}

async function cmdAuthSave(flags) {
  if (!flags.url || !flags.out) {
    throw new Error("Usage: pr-delivery auth-save --url <login-url> --out <site.auth.json>");
  }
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
      const result = await driver.finalize(context);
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
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  const rest = positional.slice(1);

  if (!cmd || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "intake") return cmdIntake(rest, flags);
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
