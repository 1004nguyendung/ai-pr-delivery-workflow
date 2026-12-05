/**
 * Unified Test Suite (Unit + Property-Based Invariants + Security + Live HTTP/SSE).
 * Run with: npm test  (pure Node.js built-in test runner, zero extra test deps)
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig, redactConfigForClient, saveConfig, validateAndNormalizeConfig } from "../src/console/config-store.mjs";
import { createConsoleServer, isAllowedLocalRequest, resolveSafeEvidenceFile } from "../src/console/server.mjs";
import { auditNetworkOrigin, EnvOrchestrator, recommendEnvMode, validateEnvConfig } from "../src/env-orchestrator.mjs";
import { initOpenSpecLocal, listOpenSpecChanges, scaffoldFromOpenSpecChange, validateOpenSpec } from "../src/openspec-bridge.mjs";
import { parseOpenSpec, renderVisualVerifyScript } from "../src/openspec-parser.mjs";
import { evaluatePrGates, extractReviewThreads, parsePrTarget, parseRepo } from "../src/pr-intake.mjs";
import { scanDirectory, scanStagedDiff, scanTextForSecrets } from "../src/security-scan.mjs";
import { formatTicketMarkdown, isValidBacklogHost, parseBacklogTarget } from "../src/ticket-intake.mjs";
import { appendUsageLog, formatLogRow, parseUsageLog, splitMarkdownRow, validateLogEntry } from "../src/usage-log.mjs";
import { buildEvidenceTableMarkdown, buildSrt, formatSrtTime, sanitizeNetworkEntry } from "../src/visual-driver.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI = path.join(REPO_ROOT, "bin", "pr-delivery.mjs");
const SAMPLE_SPEC = path.join(REPO_ROOT, "examples", "sample-change.spec.md");
const INSTALL_SH = path.join(REPO_ROOT, "install.sh");

function makePr({
  state = "OPEN",
  mergeable = "MERGEABLE",
  body = "## Acceptance Criteria\n- AC-1: Works\n![AC-1](https://example.com/a.png)",
  files = ["src/App.tsx"],
  threads = [],
  checks = [],
} = {}) {
  return {
    number: 42,
    title: "feat: sample PR",
    url: "https://github.com/org/repo/pull/42",
    state,
    mergeable,
    body,
    files: { nodes: files.map((p) => ({ path: p })) },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
    reviewThreads: { nodes: threads },
  };
}

// --- 1. PR Intake & Property Invariants ---
test("PR Intake: validates repo format, full GitHub PR URLs, and evaluates FE/BE gates accurately", () => {
  assert.deepEqual(parseRepo("owner/repo"), { owner: "owner", name: "repo" });
  assert.deepEqual(parsePrTarget("https://github.com/my-org/my-repo/pull/1006/files"), {
    owner: "my-org",
    name: "my-repo",
    prNumber: 1006,
  });
  assert.deepEqual(parsePrTarget("my-org/my-repo", "42"), {
    owner: "my-org",
    name: "my-repo",
    prNumber: 42,
  });
  for (const bad of ["", "only-owner", "a/b/c", "/repo", "owner/"]) {
    assert.throws(() => parseRepo(bad));
  }
  assert.equal(evaluatePrGates(makePr()).gatePassed, true);

  const nonVisual = evaluatePrGates(
    makePr({ body: "## Acceptance Criteria\n- AC-1: Hook\nVisual Impact: None\n", files: ["src/useHook.tsx"] })
  );
  assert.equal(nonVisual.nonVisualExempt, true);
  assert.equal(nonVisual.gatePassed, true);

  const missingImg = evaluatePrGates(makePr({ body: "## Acceptance Criteria\n- AC-1: UI", files: ["src/Btn.tsx"] }));
  assert.equal(missingImg.gatePassed, false);
  assert.ok(missingImg.warnings.some((w) => w.code === "MISSING_FE_SCREENSHOT"));
});

test("Property invariant (R3.1): non-OPEN PRs NEVER trigger MERGE_CONFLICT across 200 combinations", () => {
  const states = ["MERGED", "CLOSED", "UNKNOWN"];
  const mergeables = ["CONFLICTING", "UNKNOWN", "MERGEABLE"];
  for (let i = 0; i < 200; i++) {
    const rep = evaluatePrGates(makePr({ state: states[i % 3], mergeable: mergeables[(i * 7) % 3] }));
    assert.equal(rep.conflictTriggered, false);
    assert.equal(rep.warnings.some((w) => w.code === "MERGE_CONFLICT"), false);
  }
});

test("Property invariant: unresolved + resolved thread count always equals total threads", () => {
  for (let n = 0; n < 30; n++) {
    const threads = Array.from({ length: n }, (_, i) => ({
      isResolved: i % 2 === 0,
      isOutdated: i % 3 === 0,
      path: `f${i}.ts`,
      line: i + 1,
      comments: { nodes: [{ author: { login: "bot" }, body: "note" }] },
    }));
    const { unresolved, resolvedCount } = extractReviewThreads({ reviewThreads: { nodes: threads } });
    assert.equal(unresolved.length + resolvedCount, n);
  }
});

// --- 2. Security Scan ---
test("Security Scan: catches synthetic tokens, staged leaks & tracked .env while passing clean dirs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sec-test-"));
  try {
    fs.writeFileSync(path.join(tmp, "ok.txt"), "hello world\n");
    assert.equal(scanDirectory(tmp).passed, true);

    execFileSync("git", ["-C", tmp, "init", "-q"]);
    const fakeTok = "ghp_" + "A1b2C3d4E5".repeat(3);
    assert.ok(scanTextForSecrets(`token=${fakeTok}`, "a.txt").length >= 1);

    fs.writeFileSync(path.join(tmp, "leak.txt"), `TOKEN=${fakeTok}\n`);
    assert.equal(scanDirectory(tmp).passed, false);

    execFileSync("git", ["-C", tmp, "add", "leak.txt"]);
    assert.equal(scanStagedDiff(tmp).passed, false);

    fs.writeFileSync(path.join(tmp, ".env"), "PORT=3000\n");
    execFileSync("git", ["-C", tmp, "add", "-f", ".env"]);
    const staged = scanStagedDiff(tmp);
    assert.ok(staged.forbiddenFiles.includes(".env"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 3. Usage Log & Property Invariant ---
test("Usage Log: validates inputs and preserves exact 9 columns under 200 hostile strings", async () => {
  assert.throws(() => validateLogEntry({ task: "", type: "FE", durationMin: 1, baselineMin: 5, stepsAuto: 9, status: "PASS" }));
  assert.throws(() => validateLogEntry({ task: "PR-1", type: "FE", durationMin: -1, baselineMin: 5, stepsAuto: 9, status: "PASS" }));
  assert.throws(() => validateLogEntry({ task: "PR-1", type: "FE", durationMin: 1, baselineMin: 5, stepsAuto: 11, status: "PASS" }));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "log-test-"));
  const logPath = path.join(tmp, "usage.md");
  try {
    for (let i = 0; i < 200; i++) {
      const row = formatLogRow({
        timestamp: "2026-12-05 06:00",
        task: `PR-${i}|pipe`,
        type: i % 2 === 0 ? "FE" : "BE",
        mode: "audit-only",
        baselineMin: 20,
        durationMin: 4,
        stepsAuto: 9,
        status: i % 4 === 0 ? "FAIL" : "PASS",
        note: `Line1\nLine2 | hostile_${i}`,
      });
      assert.equal(row.split("\n").length - 1, 1);
      assert.equal(splitMarkdownRow(row).length, 9);
    }

    await appendUsageLog({ task: "PR-10", type: "FE", mode: "full", baselineMin: 30, durationMin: 10, stepsAuto: 9, status: "PASS", note: "A | B\nC" }, logPath);
    const parsed = parseUsageLog(fs.readFileSync(logPath, "utf-8"));
    assert.equal(parsed.summary.totalRuns, 1);
    assert.equal(parsed.summary.totalTimeSavedMin, 20);
    assert.equal(parsed.rows[0].notes, "A | B C");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 4. OpenSpec, Real Environment Topology & Visual Driver ---
test("OpenSpec & Environment Orchestrator enforce real target modes and origin integrity", async () => {
  const scenarios = parseOpenSpec(fs.readFileSync(SAMPLE_SPEC, "utf-8"));
  assert.equal(scenarios.length, 3);
  const code = renderVisualVerifyScript(scenarios, { specName: "sample" });
  assert.match(code, /export async function run\(page, driver, env\)/);

  assert.equal(recommendEnvMode({ feChanged: true, beChanged: true, beDeployed: false }), "fullstack-local");
  assert.equal(recommendEnvMode({ feChanged: true, beChanged: true, beDeployed: true }), "fe-local-be-dev");
  assert.equal(recommendEnvMode({ feChanged: false, beChanged: false, beDeployed: true }), "deployed");

  assert.throws(() => validateEnvConfig({ envMode: "fullstack-local", feUrl: "http://localhost:5173", beUrl: "https://dev.example.com" }));
  assert.throws(() => validateEnvConfig({ envMode: "fe-local-be-dev", feUrl: "http://localhost:5173", beUrl: "http://localhost:8080" }));
  assert.throws(() => validateEnvConfig({ envMode: "deployed", feUrl: "file:///tmp/mock.html" }));

  const audit = auditNetworkOrigin(
    [{ method: "POST", origin: "https://dev.example.com", pathname: "/api/save", isApi: true, status: 200 }],
    { envMode: "fullstack-local", expectedApiOrigin: "http://127.0.0.1:8080", feOrigin: "http://127.0.0.1:5173" }
  );
  assert.equal(audit.originValid, false);

  // Regression: fe-local-be-dev must reject unexpected origins & requireApiCalls must reject 0 calls
  const feDevBad = auditNetworkOrigin(
    [{ method: "GET", origin: "https://wrong-server.example.com", pathname: "/api/x", isApi: true, status: 200 }],
    { envMode: "fe-local-be-dev", expectedApiOrigin: "https://dev-api.example.com", feOrigin: "http://localhost:5173" }
  );
  assert.equal(feDevBad.originValid, false);

  const zeroCalls = auditNetworkOrigin([], {
    envMode: "fe-local-be-dev",
    expectedApiOrigin: "https://dev-api.example.com",
    feOrigin: "http://localhost:5173",
    requireApiCalls: true,
  });
  assert.equal(zeroCalls.originValid, false);
  assert.equal(zeroCalls.missingApiCalls, true);

  // Regression: 3rd-party icon CDNs & analytics beacons must not cause false-positive origin blocks,
  // while still failing requireApiCalls if ZERO real backend API calls occurred.
  const thirdPartyOnly = auditNetworkOrigin(
    [
      { method: "GET", origin: "https://api.iconify.design", pathname: "/solar.json", isApi: true, status: 200 },
      { method: "POST", origin: "https://www.google-analytics.com", pathname: "/g/collect", isApi: true, status: 204 },
    ],
    {
      envMode: "fullstack-local",
      expectedApiOrigin: "http://localhost:8080",
      feOrigin: "http://localhost:5173",
      requireApiCalls: true,
    }
  );
  assert.equal(thirdPartyOnly.ignoredThirdPartyCount, 2);
  assert.equal(thirdPartyOnly.totalApiCalls, 0);
  assert.equal(thirdPartyOnly.originValid, false);
  assert.equal(thirdPartyOnly.missingApiCalls, true);

  const realPlusThirdParty = auditNetworkOrigin(
    [
      { method: "GET", origin: "https://api.iconify.design", pathname: "/solar.json", isApi: true, status: 200 },
      { method: "POST", origin: "http://localhost:8080", pathname: "/api/v1/auth/login", isApi: true, status: 401 },
    ],
    {
      envMode: "fullstack-local",
      expectedApiOrigin: "http://localhost:8080",
      feOrigin: "http://localhost:5173",
      requireApiCalls: true,
    }
  );
  assert.equal(realPlusThirdParty.ignoredThirdPartyCount, 1);
  assert.equal(realPlusThirdParty.totalApiCalls, 1);
  assert.equal(realPlusThirdParty.originValid, true);

  const sanitized = sanitizeNetworkEntry(
    { url: () => "https://api.example.com/items?token=SECRET", method: () => "GET", resourceType: () => "fetch" },
    { status: () => 200 }
  );
  assert.equal(sanitized.pathname, "/items");
  assert.equal(JSON.stringify(sanitized).includes("SECRET"), false);

  const orch = new EnvOrchestrator({ envMode: "fullstack-local", feUrl: "http://127.0.0.1:59991", beUrl: "http://127.0.0.1:59992" });
  await assert.rejects(() => orch.prepare(), /\[BLOCKED\]/);

  assert.equal(formatSrtTime(-50), "00:00:00,000");
  assert.match(buildSrt([{ startMs: 0, endMs: 100, text: "Step 1" }]), /00:00:00,000 --> 00:00:00,400/);
  assert.match(buildEvidenceTableMarkdown({ title: "T", videoFile: "demo.webm", captures: [] }), /demo\.webm/);
});

// --- 5. Console Security, Hot-Reload Config, SSE & Safe Installer ---
test("Console Server: 0600 config, path-traversal block, CSRF block, and live SSE milestones", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-test-"));
  const cfgPath = path.join(tmp, "config.json");
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    loadConfig(cfgPath);
    assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    assert.equal(validateAndNormalizeConfig({}).profiles.length, 1);

    assert.equal(isAllowedLocalRequest({ host: "evil.example:4310" }, "GET").ok, false);
    assert.equal(isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "https://evil.example" }, "POST").ok, false);
    assert.equal(resolveSafeEvidenceFile(tmp, "../etc", "passwd"), null);

    // Hot-reload PUT
    const cfg = (await (await fetch(`${base}/api/config`)).json()).config;
    cfg.profiles[0].name = "Hot Reloaded";
    assert.equal((await fetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) })).status, 200);
    assert.equal((await (await fetch(`${base}/api/config`)).json()).config.profiles[0].name, "Hot Reloaded");

    // CSRF 403
    const csrf = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ action: "security-scan" }),
    });
    assert.equal(csrf.status, 403);

    // Live SSE job with deterministic milestones (no fake +3% progress)
    const runRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "security-scan", params: { targetDir: tmp } }),
    });
    assert.equal(runRes.status, 201);
    const { job } = await runRes.json();
    const sse = await (await fetch(`${base}/api/jobs/${job.id}/stream`)).text();
    assert.match(sse, /event: snapshot/);
    assert.match(sse, /\[PASS\]/);
    assert.match(sse, /event: done/);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Safe installer preserves existing real directory via backup and cleanly uninstalls", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "inst-test-"));
  const env = { ...process.env, PR_DELIVERY_HOME: fakeHome };
  try {
    const existing = path.join(fakeHome, ".gemini", "config", "skills", "pr-delivery");
    fs.mkdirSync(existing, { recursive: true });
    fs.writeFileSync(path.join(existing, "keep.txt"), "safe");

    const out = execFileSync(INSTALL_SH, [], { env, encoding: "utf-8" });
    assert.match(out, /\[BACKUP\]/);
    const backups = fs.readdirSync(path.dirname(existing)).filter((d) => d.startsWith("pr-delivery.bak."));
    assert.equal(backups.length, 1);

    execFileSync(INSTALL_SH, ["--check"], { env });
    execFileSync(INSTALL_SH, ["--uninstall"], { env });
    assert.equal(fs.existsSync(existing), false);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("Regression: EnvOrchestrator teardown kills grandchild processes in process group (zero port leaks)", async () => {
  if (process.platform === "win32") return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pgroup-test-"));
  const pidFile = path.join(tmp, "grandchild.pid");
  const orch = new EnvOrchestrator({
    envMode: "fullstack-local",
    feUrl: "http://127.0.0.1:5173",
    beUrl: "http://127.0.0.1:8080",
  });
  try {
    // Spawn shell -> grandchild node process writing its PID and sleeping
    orch._spawn(
      `node -e 'const fs=require("fs"); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(()=>{}, 10000);'`,
      { label: "TEST-PGROUP" }
    );
    // Wait up to 3s for grandchild to write its PID
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(fs.existsSync(pidFile), "Grandchild process should start and write PID");
    const grandPid = Number(fs.readFileSync(pidFile, "utf-8").trim());
    assert.ok(grandPid > 0);

    await orch.teardown();
    await new Promise((r) => setTimeout(r, 250));
    let stillAlive = true;
    try {
      process.kill(grandPid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false, `Grandchild pid ${grandPid} leaked after teardown!`);
  } finally {
    await orch.teardown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression: CLI parseArgs handles negative numbers and rejects invalid security-scan dir explicitly", async () => {
  // POSIX `--opt=-5` passes -5 cleanly to validateLogEntry
  assert.throws(
    () =>
      execFileSync("node", [CLI, "log", "--task", "PR-1", "--duration-min=-5"], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    /must be numbers >= 0/
  );
  // Ambiguous `--opt -5` fails loudly instead of silently misparsing
  assert.throws(
    () =>
      execFileSync("node", [CLI, "log", "--task", "PR-1", "--duration-min", "-5"], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    /ambiguous/
  );

  // Also verify Console server returns 400 instead of silently falling back on nonexistent targetDir
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-err-"));
  const cfgPath = path.join(tmp, "config.json");
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const cfg = (await (await fetch(`${base}/api/config`)).json()).config;
    assert.equal(cfg.profiles[0].feUrl, "");
    assert.equal(cfg.profiles[0].beUrl, "");

    const badScan = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "security-scan", params: { targetDir: "/nonexistent/path/xyz" } }),
    });
    assert.equal(badScan.status, 400);
    assert.match((await badScan.json()).error, /does not exist/);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Real OpenSpec bridge: lists active change, passes strict CLI validation & scaffolds Playwright script", () => {
  const info = listOpenSpecChanges(REPO_ROOT);
  assert.equal(info.initialized, true);
  const change = info.changes.find((c) => c.id === "visual-evidence-board");
  assert.ok(change, "Expected visual-evidence-board change in openspec/changes/");
  assert.equal(change.scenariosCount, 4);
  assert.equal(change.tasks.total, 5);

  const val = validateOpenSpec(REPO_ROOT, "visual-evidence-board");
  assert.equal(val.passed, true, `openspec validate failed: ${val.raw}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "os-scaffold-"));
  const out = path.join(tmp, "verify-board.mjs");
  try {
    const sc = scaffoldFromOpenSpecChange(REPO_ROOT, "visual-evidence-board", out);
    assert.equal(sc.scenariosCount, 4);
    execFileSync("node", ["--check", out]);

    // Verify local-only init creates openspec/, adds .git/info/exclude, leaves .gitignore & git status 100% clean
    const repoTmp = path.join(tmp, "team-repo");
    fs.mkdirSync(repoTmp, { recursive: true });
    execFileSync("git", ["-C", repoTmp, "init", "-q"]);
    const initRes = initOpenSpecLocal(repoTmp);
    assert.equal(fs.existsSync(path.join(repoTmp, "openspec", "config.yaml")), true);
    assert.equal(initRes.excludeAdded, true);
    assert.equal(fs.existsSync(path.join(repoTmp, ".gitignore")), false);
    const gitStatus = execFileSync("git", ["-C", repoTmp, "status", "--short"], { encoding: "utf-8" }).trim();
    assert.equal(gitStatus, "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Ticket Intake & Secret Redaction: validates Backlog hosts, masks API keys in GET /api/config & preserves on blank PUT", () => {
  assert.equal(isValidBacklogHost("demo-team.backlog.com"), true);
  assert.equal(isValidBacklogHost("demo-team.backlog.jp"), true);
  assert.equal(isValidBacklogHost("evil-backlog.com"), false);
  assert.equal(isValidBacklogHost("backlog.com"), false);

  assert.deepEqual(parseBacklogTarget("https://demo-team.backlog.com/view/PROJ-123#comment-9"), {
    spaceHost: "demo-team.backlog.com",
    spaceOrigin: "https://demo-team.backlog.com",
    issueKey: "PROJ-123",
  });
  assert.deepEqual(parseBacklogTarget("proj-456", "demo-team.backlog.com"), {
    spaceHost: "demo-team.backlog.com",
    spaceOrigin: "https://demo-team.backlog.com",
    issueKey: "PROJ-456",
  });
  assert.throws(() => parseBacklogTarget("https://evil.example.com/view/PROJ-1"), /Unsupported host/);

  const md = formatTicketMarkdown({
    issueKey: "PROJ-123",
    url: "https://demo-team.backlog.com/view/PROJ-123",
    summary: "Fix filter crash",
    issueType: "Bug",
    status: "Open",
    priority: "High",
    assignee: "Dev",
    reporter: "QA",
    description: "Repro steps",
    comments: [{ author: "QA", created: "2026-12-05", content: "Still failing", changes: [] }],
  });
  assert.match(md, /# \[PROJ-123\] Fix filter crash/);
  assert.match(md, /Still failing/);

  // Redaction & secret preservation on save
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bk-cfg-"));
  const cfgPath = path.join(tmp, "config.json");
  try {
    const saved = saveConfig(
      { integrations: { backlogSpaceHost: "demo-team.backlog.com", backlogApiKey: "synthetic_test_key_001" } },
      cfgPath
    );
    const clientView = redactConfigForClient(saved);
    assert.equal(clientView.integrations.backlogApiKey, "");
    assert.equal(clientView.integrations.backlogApiKeySet, true);

    // Subsequent PUT with blank key must preserve existing key on disk
    const updated = saveConfig(
      { integrations: { backlogSpaceHost: "demo-team.backlog.com", backlogApiKey: "" } },
      cfgPath
    );
    assert.equal(updated.integrations.backlogApiKey, "synthetic_test_key_001");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Unified CLI --help works cleanly", () => {
  const help = execFileSync("node", [CLI, "--help"], { encoding: "utf-8" });
  assert.match(help, /pr-delivery ticket/);
  assert.match(help, /pr-delivery intake/);
  assert.match(help, /pr-delivery console/);
});
