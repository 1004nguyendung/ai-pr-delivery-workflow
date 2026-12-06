/**
 * Unified Test Suite (Unit + Property-Based Invariants + Security + Live HTTP/SSE).
 * Strictly typed TypeScript compiled via `yarn build` and run with `node --test dist/tests/all.test.js`.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { hasAuthStateProgressed, isLoginPageUrl, writeFileAtomicSync } from "../src/cli.js";
import {
  expandHomePath,
  loadConfig,
  redactConfigForClient,
  resolveProfileApp,
  resolveProfileApps,
  resolveProfileProjectDir,
  saveConfig,
  validateAndNormalizeConfig,
} from "../src/console/config-store.js";
import { detectProjectTestCommand, JobRunner } from "../src/console/runner.js";
import {
  closeServerGracefully,
  createConsoleServer,
  isAllowedLocalRequest,
  listEvidenceRuns,
  resolveSafeEvidenceFile,
} from "../src/console/server.js";
import {
  allocateFreePort,
  auditNetworkOrigin,
  EnvOrchestrator,
  inspectPortOwners,
  isCwdMatchingTarget,
  isLocalUrl,
  isStaticAssetFetch,
  isWindowsCommandLineMatchingCwd,
  recommendEnvMode,
  validateEnvConfig,
} from "../src/env-orchestrator.js";
import {
  cleanupEvidenceDir,
  collectEvidenceArtifacts,
  evaluateUploadCleanupSafety,
  extractGitHubAssetUrl,
  filterGitHubUploadableFiles,
  isGitHubAssetUploading,
  isSafeEvidenceDir,
  mergePrBodyEvidence,
  renderUploadedEvidenceMarkdown,
  uploadEvidenceToBacklog,
} from "../src/evidence-uploader.js";
import {
  archiveOpenSpecChange,
  initOpenSpecLocal,
  listOpenSpecChanges,
  scaffoldFromOpenSpecChange,
  validateOpenSpec,
} from "../src/openspec-bridge.js";
import { parseOpenSpec, renderVisualVerifyScript } from "../src/openspec-parser.js";
import {
  evaluatePrGates,
  extractReviewThreads,
  formatPrReport,
  parsePrTarget,
  parseRepo,
  type GraphqlCheckContext,
  type GraphqlPrPayload,
  type GraphqlReviewThread,
} from "../src/pr-intake.js";
import { scanDirectory, scanStagedDiff, scanTextForSecrets } from "../src/security-scan.js";
import {
  downloadBacklogAttachments,
  fetchBacklogTicket,
  formatTicketMarkdown,
  isValidBacklogHost,
  parseBacklogTarget,
  sanitizeAttachmentFilename,
} from "../src/ticket-intake.js";
import {
  appendUsageLog,
  formatLogRow,
  parseUsageLog,
  splitMarkdownRow,
  validateLogEntry,
} from "../src/usage-log.js";
import {
  buildEvidenceTableMarkdown,
  buildSrt,
  formatSrtTime,
  loadRemappedStorageState,
  sanitizeNavigationUrl,
  sanitizeNetworkEntry,
  VisualVerifyDriver,
} from "../src/visual-driver.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled location is dist/tests/all.test.js -> 2 levels up is repository root
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const CLI = path.join(REPO_ROOT, "bin", "pr-delivery.mjs");
const SAMPLE_SPEC = path.join(REPO_ROOT, "examples", "sample-change.spec.md");
const INSTALL_SH = path.join(REPO_ROOT, "install.sh");
const INSTALL_PS1 = path.join(REPO_ROOT, "install.ps1");

function makePr({
  state = "OPEN",
  mergeable = "MERGEABLE",
  body = "## Acceptance Criteria\n- AC-1: Works\n![AC-1](https://example.com/a.png)",
  files = ["src/App.tsx"],
  threads = [],
  checks = [],
}: {
  state?: string;
  mergeable?: string;
  body?: string;
  files?: string[];
  threads?: GraphqlReviewThread[];
  checks?: GraphqlCheckContext[];
} = {}): GraphqlPrPayload {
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
    const threads: GraphqlReviewThread[] = Array.from({ length: n }, (_, i) => ({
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

    await appendUsageLog(
      { task: "PR-10", type: "FE", mode: "full", baselineMin: 30, durationMin: 10, stepsAuto: 9, status: "PASS", note: "A | B\nC" },
      logPath
    );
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
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    loadConfig(cfgPath);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    }
    assert.equal(validateAndNormalizeConfig({}).profiles.length, 1);

    assert.equal(isAllowedLocalRequest({ host: "evil.example:4310" }, "GET").ok, false);
    assert.equal(isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "https://evil.example" }, "POST").ok, false);
    assert.equal(resolveSafeEvidenceFile(tmp, "../etc", "passwd"), null);

    const cfgData = (await (await fetch(`${base}/api/config`)).json()) as { config: { profiles: Array<{ name: string }> } };
    cfgData.config.profiles[0].name = "Hot Reloaded";
    assert.equal(
      (await fetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfgData.config) })).status,
      200
    );
    const reloaded = (await (await fetch(`${base}/api/config`)).json()) as { config: { profiles: Array<{ name: string }> } };
    assert.equal(reloaded.config.profiles[0].name, "Hot Reloaded");

    const csrf = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ action: "security-scan" }),
    });
    assert.equal(csrf.status, 403);

    const runRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "security-scan", params: { targetDir: tmp } }),
    });
    assert.equal(runRes.status, 201);
    const { job } = (await runRes.json()) as { job: { id: string } };
    const sse = await (await fetch(`${base}/api/jobs/${job.id}/stream`)).text();
    assert.match(sse, /event: snapshot/);
    assert.match(sse, /\[PASS\]/);
    assert.match(sse, /event: done/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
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

    const out =
      process.platform === "win32"
        ? execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1], {
            env,
            encoding: "utf-8",
          })
        : execFileSync(INSTALL_SH, [], { env, encoding: "utf-8" });
    assert.match(out, /\[BACKUP\]/);
    const backups = fs.readdirSync(path.dirname(existing)).filter((d) => d.startsWith("pr-delivery.bak."));
    assert.equal(backups.length, 1);

    if (process.platform === "win32") {
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1, "-Check"], { env });
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1, "-Uninstall"], { env });
    } else {
      execFileSync(INSTALL_SH, ["--check"], { env });
      execFileSync(INSTALL_SH, ["--uninstall"], { env });
    }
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
    orch._spawn(
      `node -e 'const fs=require("fs"); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(()=>{}, 10000);'`,
      { label: "TEST-PGROUP" }
    );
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
  assert.throws(
    () =>
      execFileSync("node", [CLI, "log", "--task", "PR-1", "--duration-min=-5"], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    /must be numbers >= 0/
  );
  assert.throws(
    () =>
      execFileSync("node", [CLI, "log", "--task", "PR-1", "--duration-min", "-5"], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    /ambiguous/
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-err-"));
  const cfgPath = path.join(tmp, "config.json");
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const cfgData = (await (await fetch(`${base}/api/config`)).json()) as {
      config: { profiles: Array<{ feUrl: string; beUrl: string }> };
    };
    assert.equal(cfgData.config.profiles[0].feUrl, "");
    assert.equal(cfgData.config.profiles[0].beUrl, "");

    const badScan = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "security-scan", params: { targetDir: "/nonexistent/path/xyz" } }),
    });
    assert.equal(badScan.status, 400);
    const errJson = (await badScan.json()) as { error: string };
    assert.match(errJson.error, /does not exist/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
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
  assert.match(help, /pr-delivery reply/);
  assert.match(help, /pr-delivery openspec.*archive/);
  assert.match(help, /pr-delivery console/);
});

// --- 6. Audit Hardening Regressions (v2.3.1) ---
test("Regression (v2.3.1): IPv6 loopback, strict local port origin, deployed origin, nav URL sanitization & stdout pipe drain", async () => {
  assert.equal(isLocalUrl("http://[::1]:8080"), true);
  assert.equal(isLocalUrl("http://127.0.0.1:8080"), true);
  assert.equal(isLocalUrl("https://dev.example.com"), false);

  // Wrong local port in fullstack-local MUST fail
  const wrongLocalPort = auditNetworkOrigin(
    [{ method: "GET", origin: "http://localhost:9999", pathname: "/api/items", isApi: true, status: 200 }],
    { envMode: "fullstack-local", expectedApiOrigin: "http://localhost:8080", feOrigin: "http://localhost:5173" }
  );
  assert.equal(wrongLocalPort.originValid, false);

  // Loopback alias on the EXACT same port MUST pass
  const samePortAlias = auditNetworkOrigin(
    [{ method: "GET", origin: "http://127.0.0.1:8080", pathname: "/api/items", isApi: true, status: 200 }],
    { envMode: "fullstack-local", expectedApiOrigin: "http://localhost:8080", feOrigin: "http://localhost:5173" }
  );
  assert.equal(samePortAlias.originValid, true);

  // Deployed mode MUST also reject unexpected backend origins
  const deployedBad = auditNetworkOrigin(
    [{ method: "POST", origin: "https://rogue-backend.example.net", pathname: "/api/x", isApi: true, status: 200 }],
    { envMode: "deployed", expectedApiOrigin: "https://app.example.com", feOrigin: "https://app.example.com" }
  );
  assert.equal(deployedBad.originValid, false);

  // Navigation URL sanitization strips query/tokens/hash
  const cleanNav = sanitizeNavigationUrl("https://app.example.com/oauth/callback?code=SECRET_123&state=abc#tok");
  assert.equal(cleanNav, "https://app.example.com/oauth/callback");
  assert.equal(cleanNav.includes("SECRET_123"), false);

  // Heavy stdout output (>128KB) from spawned child MUST NOT deadlock
  const orch = new EnvOrchestrator({ envMode: "fullstack-local", feUrl: "http://127.0.0.1:5173", beUrl: "http://127.0.0.1:8080" });
  try {
    const child = orch._spawn(`node -e "process.stdout.write('x'.repeat(200000));"`, { label: "STDOUT-FLOOD" });
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Child deadlocked on stdout pipe!")), 4000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.equal(exitCode, 0);
  } finally {
    await orch.teardown();
  }
});

test("Regression (v2.3.1): PR Intake catches GHES URLs, CI_PENDING, CHANGES_REQUESTED & preserves threadId/lastComment", () => {
  assert.deepEqual(parsePrTarget("https://git.corp.local/team/api/pull/77"), {
    owner: "team",
    name: "api",
    prNumber: 77,
    hostname: "git.corp.local",
  });

  const pendingCi = evaluatePrGates(
    makePr({
      checks: [{ name: "ci-build", status: "IN_PROGRESS", conclusion: null }],
    })
  );
  assert.equal(pendingCi.gatePassed, false);
  assert.equal(pendingCi.ciPending.length, 1);
  assert.ok(pendingCi.warnings.some((w) => w.code === "CI_PENDING"));

  const changesRequested = evaluatePrGates({
    ...makePr(),
    reviewDecision: "CHANGES_REQUESTED",
  });
  assert.equal(changesRequested.gatePassed, false);
  assert.ok(changesRequested.warnings.some((w) => w.code === "CHANGES_REQUESTED"));

  const { unresolved } = extractReviewThreads({
    reviewThreads: {
      nodes: [
        {
          id: "PRRT_kwDO_test123",
          isResolved: false,
          isOutdated: false,
          path: "src/index.ts",
          line: 12,
          comments: {
            totalCount: 14,
            nodes: [{ author: { login: "alice" }, body: "Fix edge case" }],
          },
          lastComment: {
            nodes: [{ author: { login: "bob" } }],
          },
        },
      ],
    },
  });
  assert.equal(unresolved[0].threadId, "PRRT_kwDO_test123");
  assert.equal(unresolved[0].commentCount, 14);
  assert.equal(unresolved[0].lastAuthor, "bob");
});

test("Regression (v2.3.1): Security Scan reports exact staged line numbers, scans external tests/, respects .gitignore & detects new patterns", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sec-v231-"));
  const logFile = path.join(tmp, "auto-fail.md");
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    fs.writeFileSync(path.join(tmp, ".gitignore"), ".env\n");
    const fakeKey = "sk_live_" + "AbCdEf1234567890".repeat(2);
    // Gitignored .env should NOT fail scanDirectory
    fs.writeFileSync(path.join(tmp, ".env"), `STRIPE=${fakeKey}\n`);
    assert.equal(scanDirectory(tmp).passed, true);

    // External repo tests/ file WITH secret at line 4 MUST be caught with exact line=4
    fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "tests", "fixture.ts"),
      `// line 1\n// line 2\n// line 3\nconst key = "${fakeKey}";\n`
    );
    execFileSync("git", ["-C", tmp, "add", "tests/fixture.ts"]);
    const staged = scanStagedDiff(tmp);
    assert.equal(staged.passed, false);
    assert.equal(staged.findings[0].file, "tests/fixture.ts");
    assert.equal(staged.findings[0].line, 4);

    // New patterns: Slack webhook & DB URL with credentials
    const fakeSlack = "https://hooks.slack.com/services/T12345678/B12345678/" + "A1b2C3d4E5f6G7h8I9";
    assert.ok(scanTextForSecrets(fakeSlack, "cfg.ts").some((f) => f.rule === "Slack Webhook URL"));
    assert.ok(
      scanTextForSecrets("postgres://admin:supersecret99@db.prod.local:5432/app", "db.ts").some(
        (f) => f.rule === "Database URL with Credentials"
      )
    );

    // Branch 3 auto-log on failure via CLI
    assert.throws(() =>
      execFileSync(
        "node",
        [CLI, "security", "--staged", "--auto-log-task", "TASK-SEC-1", "--log-file", logFile, tmp],
        { stdio: ["ignore", "pipe", "pipe"] }
      )
    );
    assert.equal(fs.existsSync(logFile), true);
    const parsed = parseUsageLog(fs.readFileSync(logFile, "utf-8"));
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].task, "TASK-SEC-1");
    assert.equal(parsed.rows[0].status, "FAIL");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.3.1): Console redacts webhookUrl, handles invalid HTTP Range 416, prefers demo.mp4 & supports beCwd fallback", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-v231-"));
  const cfgPath = path.join(tmp, "config.json");
  const evRoot = path.join(tmp, "evidence");
  const runDir = path.join(evRoot, "run-1");
  const beDir = path.join(tmp, "backend-repo");
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(beDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "demo.webm"), Buffer.from("webmdata"));
  fs.writeFileSync(path.join(runDir, "demo.mp4"), Buffer.from("mp4data123"));
  fs.writeFileSync(path.join(runDir, "empty.mp4"), Buffer.alloc(0));

  const saved = saveConfig(
    {
      evidenceRoot: evRoot,
      webhookUrl: "https://hooks.slack.com/services/T000/B000/SECRET_TEST_TOKEN_1234",
      integrations: { backlogSpaceHost: "demo.backlog.com", backlogApiKey: "secret_bk_key_001" },
    },
    cfgPath
  );
  const redacted = redactConfigForClient(saved);
  assert.equal(redacted.webhookUrl, "");
  assert.equal(redacted.webhookUrlSet, true);
  assert.equal(redacted.integrations.backlogApiKey, "");
  assert.equal(redacted.integrations.backlogApiKeySet, true);

  // Blank save preserves both secrets; clear flags erase them
  const preserved = saveConfig({ evidenceRoot: evRoot, webhookUrl: "", integrations: { backlogSpaceHost: "demo.backlog.com", backlogApiKey: "" } }, cfgPath);
  assert.match(preserved.webhookUrl, /SECRET_TEST_TOKEN_1234/);
  assert.equal(preserved.integrations.backlogApiKey, "secret_bk_key_001");

  const cleared = saveConfig(
    {
      evidenceRoot: evRoot,
      webhookUrl: "",
      clearWebhookUrl: true,
      integrations: { backlogSpaceHost: "demo.backlog.com", backlogApiKey: "", clearBacklogApiKey: true },
    },
    cfgPath
  );
  assert.equal(cleared.webhookUrl, "");
  assert.equal(cleared.integrations.backlogApiKey, "");

  // Prefer demo.mp4 over demo.webm
  const runs = listEvidenceRuns(evRoot);
  assert.equal(runs[0].video, "demo.mp4");

  // BE-only profile directory fallback
  assert.equal(
    resolveProfileProjectDir({ ...saved.profiles[0], feCwd: "", beCwd: beDir }, tmp),
    beDir
  );

  // HTTP Range 416 guard on out-of-bounds and empty video files
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const oob = await fetch(`${base}/api/evidence-file?run=run-1&file=demo.mp4`, {
      headers: { Range: "bytes=99999-" },
    });
    assert.equal(oob.status, 416);

    const emptyRange = await fetch(`${base}/api/evidence-file?run=run-1&file=empty.mp4`, {
      headers: { Range: "bytes=0-10" },
    });
    assert.equal(emptyRange.status, 416);

    const validRange = await fetch(`${base}/api/evidence-file?run=run-1&file=demo.mp4`, {
      headers: { Range: "bytes=0-3" },
    });
    assert.equal(validRange.status, 206);
    assert.equal(await validRange.text(), "mp4d");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.3.1): OpenSpec parser handles RENAMED/BUT & archiveOpenSpecChange archives cleanly", () => {
  const scenarios = parseOpenSpec(`## RENAMED Requirements
### Requirement: Renamed Rule
#### Scenario: Handles BUT step
- **GIVEN** a precondition
- **WHEN** action happens
- **THEN** outcome occurs
- **BUT** side effect does not happen
`);
  assert.equal(scenarios.length, 1);
  assert.equal(scenarios[0].changeType, "RENAMED");
  assert.equal(scenarios[0].steps.some((s) => s.keyword === "BUT"), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "os-archive-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    initOpenSpecLocal(tmp);
    const chDir = path.join(tmp, "openspec", "changes", "sample-arch");
    fs.mkdirSync(path.join(chDir, "specs", "core"), { recursive: true });
    fs.writeFileSync(path.join(chDir, "proposal.md"), "# Sample Archive\n\n## Why\nTest archive.\n");
    fs.writeFileSync(path.join(chDir, "tasks.md"), "- [x] Done\n");
    fs.writeFileSync(
      path.join(chDir, "specs", "core", "spec.md"),
      "## ADDED Requirements\n\n### Requirement: Sample Behavior\nThe system SHALL work.\n\n#### Scenario: Works\n- **WHEN** invoked\n- **THEN** succeeds\n"
    );

    const res = archiveOpenSpecChange(tmp, "sample-arch");
    assert.equal(res.passed, true, `archive failed: ${res.raw}`);
    assert.equal(fs.existsSync(chDir), false);
    const archiveEntries = fs.readdirSync(path.join(tmp, "openspec", "changes", "archive"));
    assert.ok(archiveEntries.some((e) => e.includes("sample-arch")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 7. v2.3.2 Audit Hardening & Completeness Regressions ---
test("Regression (v2.3.2): Security scanner catches prefixed/camelCase secrets, respects subdirs & --json; Usage log rejects Infinity", () => {
  assert.ok(scanTextForSecrets('BACKLOG_API_KEY="AbCdEfGhIjKlMnOpQrSt"', "a.ts").length >= 1);
  assert.ok(scanTextForSecrets("JWT_SECRET_KEY=AbCdEfGhIjKlMnOpQrSt", ".env.local").length >= 1);
  assert.ok(scanTextForSecrets('const apiKey = "AbCdEfGhIjKlMnOpQrSt";', "b.ts").length >= 1);
  assert.equal(scanTextForSecrets("const apiKey = process.env.BACKLOG_API_KEY;", "c.ts").length, 0);
  assert.equal(scanTextForSecrets("backlogApiKey: config.integrations.backlogApiKey,", "d.ts").length, 0);

  assert.throws(() =>
    validateLogEntry({ task: "T-1", type: "FE", durationMin: Infinity, baselineMin: 10, stepsAuto: 9, status: "PASS" })
  );
  assert.throws(() =>
    validateLogEntry({ task: "T-1", type: "FE", durationMin: 5, baselineMin: Infinity, stepsAuto: 9, status: "PASS" })
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sec-v232-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    fs.writeFileSync(path.join(tmp, ".gitignore"), "sub/ignored.env\n");
    fs.mkdirSync(path.join(tmp, "sub"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "sub", "ignored.env"), 'BACKLOG_API_KEY="AbCdEfGhIjKlMnOpQrSt"\n');
    fs.writeFileSync(path.join(tmp, "sub", "clean.ts"), "export const ok = true;\n");

    // Scanning a subdirectory MUST still respect repo root .gitignore
    assert.equal(scanDirectory(path.join(tmp, "sub")).passed, true);

    const secJsonOut = execFileSync("node", [CLI, "security", "--json", path.join(tmp, "sub")], { encoding: "utf-8" });
    const parsedSec = JSON.parse(secJsonOut) as { passed: boolean; mode: string };
    assert.equal(parsedSec.passed, true);
    assert.equal(parsedSec.mode, "dir");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.3.2): openspec validate --json valid, --port validated, protocol guards, custom ignoreOrigins & SIGTERM teardown", async () => {
  // openspec validate --json must output strictly parseable JSON
  const rawJson = execFileSync("node", [CLI, "openspec", "validate", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
  });
  const parsedVal = JSON.parse(rawJson) as { passed: boolean; changeId: string };
  assert.equal(parsedVal.passed, true);

  // Invalid console port must be rejected explicitly
  assert.throws(
    () => execFileSync("node", [CLI, "console", "--port", "abc"], { stdio: ["ignore", "pipe", "pipe"] }),
    /Invalid --port/
  );

  // Non-http(s) protocols must be rejected in ALL modes (both feUrl and beUrl)
  assert.throws(() =>
    validateEnvConfig({ envMode: "fe-local-be-dev", feUrl: "http://localhost:5173", beUrl: "file:///etc/passwd" })
  );
  assert.throws(() =>
    validateEnvConfig({ envMode: "deployed", feUrl: "https://app.example.com", beUrl: "ftp://bad.example.com" })
  );
  assert.throws(() =>
    validateEnvConfig({ envMode: "fullstack-local", feUrl: "http://localhost:5173", beUrl: "ftp://localhost:8080" })
  );

  // Custom ignoreOrigins supports full origin, hostname, and parent domain
  const customIgnored = auditNetworkOrigin(
    [
      { method: "POST", origin: "https://sub.auth0.com", pathname: "/oauth/token", isApi: true, status: 200 },
      { method: "GET", origin: "http://localhost:8080", pathname: "/api/me", isApi: true, status: 200 },
    ],
    {
      envMode: "fullstack-local",
      expectedApiOrigin: "http://localhost:8080",
      feOrigin: "http://localhost:5173",
      requireApiCalls: true,
      ignoreOrigins: ["auth0.com"],
    }
  );
  assert.equal(customIgnored.ignoredThirdPartyCount, 1);
  assert.equal(customIgnored.totalApiCalls, 1);
  assert.equal(customIgnored.originValid, true);

  // SIGTERM to `pr-delivery verify` MUST tear down spawned detached BE child (zero zombie ports)
  if (process.platform !== "win32") {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sigterm-verify-"));
    const pidFile = path.join(tmp, "be.pid");
    const dummyScript = path.join(tmp, "noop.mjs");
    fs.writeFileSync(dummyScript, "export async function run() {}\n");
    const beCmd = `node -e 'const fs=require("fs"); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(()=>{}, 10000);'`;
    const cliProc = spawn(
      "node",
      [
        CLI,
        "verify",
        dummyScript,
        "--env-mode",
        "fullstack-local",
        "--fe-url",
        "http://127.0.0.1:59981",
        "--be-url",
        "http://127.0.0.1:59982",
        "--be-cmd",
        beCmd,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    try {
      const deadline = Date.now() + 4000;
      while (!fs.existsSync(pidFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(fs.existsSync(pidFile), "Spawned BE child should write its PID");
      const bePid = Number(fs.readFileSync(pidFile, "utf-8").trim());
      assert.ok(bePid > 0);

      cliProc.kill("SIGTERM");
      await new Promise<void>((resolve) => cliProc.once("exit", () => resolve()));
      await new Promise((r) => setTimeout(r, 250));

      let stillAlive = true;
      try {
        process.kill(bePid, 0);
      } catch {
        stillAlive = false;
      }
      assert.equal(stillAlive, false, `Detached BE child pid ${bePid} leaked after SIGTERM to pr-delivery verify!`);
    } finally {
      try {
        cliProc.kill("SIGKILL");
      } catch {
        // already exited
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Regression (v2.3.2): PR DATA_TRUNCATED + dual warnings, OpenSpec step variants, evidence note & Console openspec-scaffold", async () => {
  const truncatedReport = evaluatePrGates({
    ...makePr(),
    truncated: { files: true, reviewThreads: false },
  });
  assert.equal(truncatedReport.gatePassed, false);
  assert.equal(truncatedReport.truncated.files, true);
  assert.ok(truncatedReport.warnings.some((w) => w.code === "DATA_TRUNCATED"));

  const dualReport = evaluatePrGates({
    ...makePr({
      threads: [
        {
          id: "PRRT_1",
          isResolved: false,
          isOutdated: false,
          path: "src/a.ts",
          line: 10,
          comments: { totalCount: 1, nodes: [{ author: { login: "rev" }, body: "fix" }] },
        },
      ],
    }),
    reviewDecision: "CHANGES_REQUESTED",
  });
  assert.ok(dualReport.warnings.some((w) => w.code === "UNRESOLVED_THREADS"));
  assert.ok(dualReport.warnings.some((w) => w.code === "CHANGES_REQUESTED"));

  const variants = parseOpenSpec(`## ADDED Requirements
### Requirement: Step Syntax Variants
#### Scenario: Accepts bold, colon, and plain keywords
- **GIVEN:** a starting state
- **WHEN**: the user acts
- THEN the result appears
`);
  assert.equal(variants.length, 1);
  assert.deepEqual(
    variants[0].steps.map((s) => s.keyword),
    ["GIVEN", "WHEN", "THEN"]
  );

  const md = buildEvidenceTableMarkdown({
    title: "T",
    videoFile: "demo.mp4",
    captures: [{ acId: "AC-1", caption: "Works", passed: true, relativePath: "AC-1.png" }],
  });
  assert.match(md, /upload\/drag-and-drop/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-v232-"));
  const cfgPath = path.join(tmp, "config.json");
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const osData = (await (await fetch(`${base}/api/openspec`)).json()) as { isWorkflowSelfRepo: boolean };
    assert.equal(osData.isWorkflowSelfRepo, true);

    const outScript = path.join(tmp, "scaffolded.mjs");
    const runRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "openspec-scaffold",
        params: { changeId: "visual-evidence-board", outPath: outScript },
      }),
    });
    assert.equal(runRes.status, 201);
    const { job } = (await runRes.json()) as { job: { id: string } };
    const sse = await (await fetch(`${base}/api/jobs/${job.id}/stream`)).text();
    assert.match(sse, /event: done/);
    assert.equal(fs.existsSync(outScript), true);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 8. v2.4.0 Features & Final Polish Regressions ---
test("Feature (v2.4.0): Backlog attachment download sanitizes filenames, dedups & protects API key; non-git security scan catches forbidden files", async () => {
  assert.equal(sanitizeAttachmentFilename("../../evil screen.png", 1), "evil_screen.png");
  assert.equal(sanitizeAttachmentFilename("...", 99), "attachment-99");

  const secretKey = "synthetic_backlog_key_9999";
  const mockServer = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    assert.equal(u.searchParams.get("apiKey"), secretKey);
    if (u.pathname.endsWith("/attachments/1")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from("PNG_BYTES_1"));
      return;
    }
    if (u.pathname.endsWith("/attachments/2")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from("PNG_BYTES_2"));
      return;
    }
    res.writeHead(500);
    res.end("boom");
  });
  await new Promise<void>((r) => mockServer.listen(0, "127.0.0.1", r));
  const addr = mockServer.address() as AddressInfo;
  const baseOrigin = `http://127.0.0.1:${addr.port}`;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v240-att-"));
  const outDir = path.join(tmp, "downloads");
  const nonGitDir = path.join(tmp, "plain-folder");
  try {
    const target = { spaceHost: "demo.backlog.com", spaceOrigin: "https://demo.backlog.com", issueKey: "PROJ-9" };
    const downloaded = await downloadBacklogAttachments(
      target,
      secretKey,
      [
        { id: 1, name: "../../bug screen.png", size: 11 },
        { id: 2, name: "bug_screen.png", size: 11 },
      ],
      outDir,
      { baseOrigin }
    );
    assert.equal(downloaded.length, 2);
    assert.equal(path.dirname(downloaded[0].localPath!), path.resolve(outDir));
    assert.equal(path.basename(downloaded[0].localPath!), "bug_screen.png");
    assert.equal(path.basename(downloaded[1].localPath!), "bug_screen_2.png");
    assert.equal(fs.readFileSync(downloaded[0].localPath!, "utf-8"), "PNG_BYTES_1");
    assert.equal(fs.readFileSync(downloaded[1].localPath!, "utf-8"), "PNG_BYTES_2");

    const md = formatTicketMarkdown({ issueKey: "PROJ-9", summary: "UI bug", attachments: downloaded });
    assert.ok(md.includes(downloaded[0].localPath!));

    await assert.rejects(
      () => downloadBacklogAttachments(target, secretKey, [{ id: 500, name: "fail.png", size: 10 }], outDir, { baseOrigin }),
      (err: Error) => !err.message.includes(secretKey) && /HTTP 500/.test(err.message)
    );

    // Non-git directory MUST still catch forbidden files while allowing .env.example
    fs.mkdirSync(nonGitDir, { recursive: true });
    fs.writeFileSync(path.join(nonGitDir, ".env"), "PORT=3000\n");
    fs.writeFileSync(path.join(nonGitDir, ".env.example"), "PORT=3000\n");
    fs.writeFileSync(path.join(nonGitDir, "server.pem"), "dummy\n");
    fs.writeFileSync(path.join(nonGitDir, "app.auth.json"), "{}\n");
    const nonGitScan = scanDirectory(nonGitDir);
    assert.equal(nonGitScan.passed, false);
    assert.ok(nonGitScan.forbiddenFiles.includes(".env"));
    assert.ok(nonGitScan.forbiddenFiles.includes("server.pem"));
    assert.ok(nonGitScan.forbiddenFiles.includes("app.auth.json"));
    assert.equal(nonGitScan.forbiddenFiles.includes(".env.example"), false);
  } finally {
    await new Promise<void>((r) => mockServer.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.4.0): PR FE_FILE_RE + checks truncation, global CLI installer symlink & graceful SSE server shutdown", async () => {
  // FE file detection covers .astro/.hbs/public/*.js without false positives on backend files
  assert.equal(evaluatePrGates(makePr({ files: ["src/pages/index.astro"] })).isFrontend, true);
  assert.equal(evaluatePrGates(makePr({ files: ["views/mail.hbs"] })).isFrontend, true);
  assert.equal(evaluatePrGates(makePr({ files: ["src/console/public/app.js"] })).isFrontend, true);
  assert.equal(evaluatePrGates(makePr({ files: ["app/services/billing.ts", "src/server.ts"] })).isFrontend, false);

  // CI check truncation (>100 checks) triggers DATA_TRUNCATED gate
  const checksTrunc = evaluatePrGates({
    ...makePr(),
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: { pageInfo: { hasNextPage: true }, nodes: [] },
            },
          },
        },
      ],
    },
  });
  assert.equal(checksTrunc.gatePassed, false);
  assert.equal(checksTrunc.truncated.checks, true);
  assert.ok(checksTrunc.warnings.some((w) => w.code === "DATA_TRUNCATED"));

  // Installer links & cleanly uninstalls ~/.local/bin/pr-delivery (or pr-delivery.cmd on Windows)
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "v240-inst-"));
  const env = { ...process.env, PR_DELIVERY_HOME: fakeHome };
  try {
    if (process.platform === "win32") {
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1], { env, encoding: "utf-8" });
      const cliShim = path.join(fakeHome, ".local", "bin", "pr-delivery.cmd");
      assert.equal(fs.existsSync(cliShim), true);
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1, "-Check"], { env });
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1, "-Uninstall"], { env });
      assert.equal(fs.existsSync(cliShim), false);
    } else {
      execFileSync(INSTALL_SH, [], { env, encoding: "utf-8" });
      const cliLink = path.join(fakeHome, ".local", "bin", "pr-delivery");
      assert.equal(fs.lstatSync(cliLink).isSymbolicLink(), true);
      execFileSync(INSTALL_SH, ["--check"], { env });
      execFileSync(INSTALL_SH, ["--uninstall"], { env });
      assert.equal(fs.existsSync(cliLink), false);
    }
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  // Console graceful shutdown closes promptly even with an active keep-alive connection
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v240-shut-"));
  const cfgPath = path.join(tmp, "config.json");
  const { server, runner } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const req = http.get(`http://127.0.0.1:${addr.port}/api/config`, { headers: { Connection: "keep-alive" } });
  req.on("error", () => {});
  await new Promise<void>((resolve) => req.once("response", (res) => { res.resume(); resolve(); }));
  try {
    const start = Date.now();
    await new Promise<void>((resolve) => closeServerGracefully(server, runner, resolve));
    assert.ok(Date.now() - start < 2000, "Server should close immediately without waiting on keep-alive sockets");
  } finally {
    req.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 9. v2.5.0 Automated Evidence Upload (Backlog + GitHub PR) & Safe Local Cleanup ---
test("Feature (v2.5.0): Backlog evidence upload attaches screenshots/video via multipart + comment & never leaks API key", async () => {
  const secretKey = "synthetic_upload_key_2500";
  let nextAttId = 101;
  const receivedAttachments: string[] = [];
  let receivedCommentBody = "";

  const mockServer = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    assert.equal(u.searchParams.get("apiKey"), secretKey);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      if (req.method === "POST" && u.pathname === "/api/v2/space/attachment") {
        if (raw.includes("FORCE_FAIL_UPLOAD")) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ errors: [{ message: "File too large" }] }));
          return;
        }
        const m = raw.match(/filename="([^"]+)"/);
        const fname = m ? m[1] : `file-${nextAttId}`;
        receivedAttachments.push(fname);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: nextAttId++, name: fname, size: raw.length }));
        return;
      }
      if (req.method === "POST" && u.pathname === "/api/v2/issues/PROJ-55/comments") {
        receivedCommentBody = raw;
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 777, created: "2026-12-06T07:00:00Z" }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });

  await new Promise<void>((r) => mockServer.listen(0, "127.0.0.1", r));
  const addr = mockServer.address() as AddressInfo;
  const baseOrigin = `http://127.0.0.1:${addr.port}`;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v250-bk-up-"));
  try {
    fs.writeFileSync(path.join(tmp, "AC-1.png"), Buffer.from("FAKE_PNG_1"));
    fs.writeFileSync(path.join(tmp, "demo.mp4"), Buffer.from("FAKE_MP4_1"));
    fs.writeFileSync(
      path.join(tmp, "evidence-meta.json"),
      JSON.stringify({
        title: "Quick Add Verification",
        videoFile: "demo.mp4",
        captures: [{ acId: "AC-1", caption: "Renders 3 chips", passed: true, relativePath: "AC-1.png" }],
      })
    );
    fs.writeFileSync(
      path.join(tmp, "network-proof.json"),
      JSON.stringify({
        environment: {
          envMode: "fullstack-local",
          feUrl: "http://localhost:5173",
          beUrl: "http://localhost:8080",
          expectedApiOrigin: "http://localhost:8080",
        },
        audit: { totalApiCalls: 2, originValid: true, serverErrors: [] },
      })
    );

    const target = { spaceHost: "demo.backlog.com", spaceOrigin: "https://demo.backlog.com", issueKey: "PROJ-55" };
    const res = await uploadEvidenceToBacklog({
      runDir: tmp,
      target,
      apiKey: secretKey,
      prUrl: "https://github.com/org/repo/pull/88",
      baseOrigin,
    });

    assert.equal(res.issueKey, "PROJ-55");
    assert.equal(res.commentId, 777);
    assert.equal(res.commentUrl, "https://demo.backlog.com/view/PROJ-55#comment-777");
    assert.deepEqual(receivedAttachments, ["AC-1.png", "demo.mp4"]);
    assert.equal(res.uploaded.length, 2);

    const params = new URLSearchParams(receivedCommentBody);
    assert.deepEqual(params.getAll("attachmentId[]"), ["101", "102"]);
    assert.match(params.get("content") || "", /Quick Add Verification/);
    assert.match(params.get("content") || "", /https:\/\/github\.com\/org\/repo\/pull\/88/);

    // Error path must never leak apiKey
    fs.writeFileSync(path.join(tmp, "AC-2.png"), Buffer.from("FORCE_FAIL_UPLOAD"));
    await assert.rejects(
      () => uploadEvidenceToBacklog({ runDir: tmp, target, apiKey: secretKey, baseOrigin }),
      (err: Error) => !err.message.includes(secretKey) && /HTTP 413/.test(err.message)
    );
  } finally {
    await new Promise<void>((r) => mockServer.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.5.0): GitHub asset parser, PR body merge idempotency, safe cleanup & Console DELETE /api/evidence", async () => {
  assert.deepEqual(parsePrTarget("my-org/my-repo#789"), { owner: "my-org", name: "my-repo", prNumber: 789 });

  assert.equal(
    extractGitHubAssetUrl("![AC-1](https://github.com/user-attachments/assets/abc-123-def)"),
    "https://github.com/user-attachments/assets/abc-123-def"
  );
  assert.equal(
    extractGitHubAssetUrl('<img width="1280" src="https://github.com/user-attachments/assets/img-999" />'),
    "https://github.com/user-attachments/assets/img-999"
  );
  assert.equal(
    extractGitHubAssetUrl("https://github.com/user-attachments/assets/vid-456\n"),
    "https://github.com/user-attachments/assets/vid-456"
  );
  assert.equal(
    extractGitHubAssetUrl("![AC-1](https://git.corp.local/user-attachments/assets/ghes-789)", "git.corp.local"),
    "https://git.corp.local/user-attachments/assets/ghes-789"
  );

  // Tilde path expansion across CLI & config-store
  assert.equal(expandHomePath("~/.pr-delivery-github.auth.json"), path.join(os.homedir(), ".pr-delivery-github.auth.json"));
  const normHome = validateAndNormalizeConfig({
    integrations: { backlogSpaceHost: "", backlogApiKey: "", githubAuthState: "~/.pr-delivery-github.auth.json" },
  });
  assert.equal(normHome.integrations.githubAuthState, path.join(os.homedir(), ".pr-delivery-github.auth.json"));

  // Idempotent PR body evidence section merge
  const first = mergePrBodyEvidence("## Summary\nHello", "## AC Verification\nRun 1");
  assert.match(first, /Run 1/);
  const second = mergePrBodyEvidence(first, "## AC Verification\nRun 2");
  assert.match(second, /Run 2/);
  assert.equal(second.includes("Run 1"), false);
  assert.equal(second.split("<!-- pr-delivery-evidence:start -->").length - 1, 1);

  // Safe cleanup refuses system/home/cwd/git-repo directories
  assert.equal(isSafeEvidenceDir(os.homedir()), false);
  assert.equal(isSafeEvidenceDir(process.cwd()), false);
  assert.equal(isSafeEvidenceDir(REPO_ROOT), false);
  assert.throws(() => cleanupEvidenceDir(REPO_ROOT), /Refusing to delete/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v250-clean-"));
  const evRoot = path.join(tmp, "evidence");
  const runDir = path.join(evRoot, "run-ok");
  const cfgPath = path.join(tmp, "config.json");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "AC-1.png"), Buffer.from("PNG"));
  fs.writeFileSync(path.join(runDir, "demo.mp4"), Buffer.from("MP4"));
  fs.writeFileSync(path.join(runDir, "evidence-table.md"), "| AC-1 |\n");

  const collected = collectEvidenceArtifacts(runDir);
  const rendered = renderUploadedEvidenceMarkdown({
    evidence: collected,
    uploadedUrls: {
      "AC-1.png": "https://github.com/user-attachments/assets/img-1",
      "demo.mp4": "https://github.com/user-attachments/assets/vid-1",
    },
    backlogCommentUrl: "https://demo.backlog.com/view/PROJ-55#comment-777",
    target: "github",
  });
  assert.match(rendered, /!\[AC-1\]\(https:\/\/github\.com\/user-attachments\/assets\/img-1\)/);
  assert.match(rendered, /https:\/\/github\.com\/user-attachments\/assets\/vid-1/);
  assert.match(rendered, /https:\/\/demo\.backlog\.com\/view\/PROJ-55#comment-777/);
  assert.equal(rendered.includes("drag-and-drop"), false);

  // CLI upload requires at least --ticket or --pr
  assert.throws(
    () => execFileSync("node", [CLI, "upload", runDir], { stdio: ["ignore", "pipe", "pipe"] }),
    /Specify at least one upload destination/
  );

  // Console DELETE /api/evidence rejects path traversal & cleanly deletes valid run
  saveConfig({ evidenceRoot: evRoot }, cfgPath);
  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const badDel = await fetch(`${base}/api/evidence`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: "../etc" }),
    });
    assert.equal(badDel.status, 404);

    const okDel = await fetch(`${base}/api/evidence`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: "run-ok" }),
    });
    assert.equal(okDel.status, 200);
    assert.equal(fs.existsSync(runDir), false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 10. v2.5.2 Deep Audit Hardening Regressions ---
test("Regression (v2.5.2): Backlog GET redacts API key; security-scan allows git rm .env & locales/auth.json", async () => {
  const secretKey = "synthetic_get_secret_2520";
  const target = { spaceHost: "demo.backlog.com", spaceOrigin: "https://demo.backlog.com", issueKey: "PROJ-1" };
  await assert.rejects(
    () => fetchBacklogTicket(target, secretKey, { baseOrigin: "http://127.0.0.1:1" }),
    (err: Error) => !err.message.includes(secretKey) && /Backlog request failed/.test(err.message)
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sec-v252-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    execFileSync("git", ["-C", tmp, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", tmp, "config", "user.name", "Test"]);

    // Legitimate i18n auth.json and oauth.json MUST NOT trigger forbiddenFiles
    fs.mkdirSync(path.join(tmp, "src", "locales", "en"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "src", "locales", "en", "auth.json"), '{"login":"Sign in"}\n');
    fs.writeFileSync(path.join(tmp, "oauth.json"), '{"provider":"github"}\n');
    execFileSync("git", ["-C", tmp, "add", "src/locales/en/auth.json", "oauth.json"]);
    assert.equal(scanStagedDiff(tmp).passed, true);
    assert.equal(scanDirectory(tmp).passed, true);

    // Commit a mistakenly added .env, then stage `git rm .env` — cleanup commit MUST pass
    fs.writeFileSync(path.join(tmp, ".env"), "PORT=3000\n");
    execFileSync("git", ["-C", tmp, "add", "-f", ".env"]);
    execFileSync("git", ["-C", tmp, "commit", "-qm", "oops"]);
    execFileSync("git", ["-C", tmp, "rm", "-q", ".env"]);
    const rmScan = scanStagedDiff(tmp);
    assert.equal(rmScan.passed, true, `git rm .env should pass, got: ${JSON.stringify(rmScan.forbiddenFiles)}`);

    // *.auth.json MUST still be caught
    fs.writeFileSync(path.join(tmp, "site.auth.json"), "{}\n");
    execFileSync("git", ["-C", tmp, "add", "-f", "site.auth.json"]);
    assert.equal(scanStagedDiff(tmp).forbiddenFiles.includes("site.auth.json"), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.5.2): PR Intake honors evidence in PR comments & top-level reviews; GitHub uploading check ignores filenames", () => {
  const prWithCommentEvidence = evaluatePrGates({
    ...makePr({ body: "## Summary\nRefactor modal", files: ["src/Modal.tsx"] }),
    comments: {
      nodes: [
        {
          body: "<!-- pr-delivery-evidence:start -->\n## AC Verification\n- AC-1: Modal opens\n![AC-1](https://github.com/user-attachments/assets/abc-123)\n<!-- pr-delivery-evidence:end -->",
        },
      ],
    },
    reviews: {
      nodes: [
        { state: "CHANGES_REQUESTED", body: "Please handle empty array edge case", author: { login: "reviewer1" } },
      ],
    },
    reviewDecision: "CHANGES_REQUESTED",
  });
  assert.equal(prWithCommentEvidence.hasAc, true);
  assert.equal(prWithCommentEvidence.hasImage, true);
  assert.equal(prWithCommentEvidence.warnings.some((w) => w.code === "MISSING_FE_SCREENSHOT"), false);
  assert.equal(prWithCommentEvidence.warnings.some((w) => w.code === "MISSING_AC"), false);
  assert.equal(prWithCommentEvidence.changeRequestReviews.length, 1);
  assert.match(formatPrReport(prWithCommentEvidence), /Review #1 \[CHANGES_REQUESTED\] \(reviewer1\): Please handle empty array/);

  assert.equal(isGitHubAssetUploading("![Uploading AC-1.png...]()"), true);
  assert.equal(
    isGitHubAssetUploading("![AC-1-uploading-state](https://github.com/user-attachments/assets/abc-123)"),
    false
  );
  assert.equal(
    extractGitHubAssetUrl("![AC-1-uploading-state](https://github.com/user-attachments/assets/abc-123)"),
    "https://github.com/user-attachments/assets/abc-123"
  );
});

test("Regression (v2.5.2): EnvOrchestrator fail-fast, 0-AC finalize block, Console open-folder/BE-layer/scaffold-sync & Slack webhook", async () => {
  // 1. EnvOrchestrator must fail fast (< 5s) when spawned BE crashes immediately, surfacing stdout tail
  const crashOrch = new EnvOrchestrator({
    envMode: "fullstack-local",
    feUrl: "http://127.0.0.1:59971",
    beUrl: "http://127.0.0.1:59972",
    beCmd: `node -e "console.log('BOOT_FAILURE_MARKER'); process.exit(2);"`,
  });
  const startMs = Date.now();
  await assert.rejects(
    () => crashOrch.prepare(),
    (err: Error) => /exited early \(code=2/.test(err.message) && /BOOT_FAILURE_MARKER/.test(err.message)
  );
  assert.ok(Date.now() - startMs < 5000, "waitForUrl should fail fast on dead child instead of waiting 90s");
  await crashOrch.teardown();

  // 2. VisualVerifyDriver.finalize() MUST block when 0 AC screenshots were captured (Rule E4)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v252-suite-"));
  const evDir = path.join(tmp, "ev-zero");
  const cfgPath = path.join(tmp, "config.json");
  const feRepo = path.join(tmp, "fe-repo");
  const beRepo = path.join(tmp, "be-repo");
  fs.mkdirSync(feRepo, { recursive: true });
  fs.mkdirSync(path.join(beRepo, "openspec", "changes"), { recursive: true });
  const evRoot = path.join(tmp, "evidence");
  const runDir = path.join(evRoot, "run-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "shot.webp"), Buffer.from("WEBP"));

  const listeners = new Map<string, (res: unknown) => void>();
  const fakeMainFrame = {};
  const fakePage = {
    addInitScript: async () => {},
    on: (evt: string, fn: (res: unknown) => void) => listeners.set(evt, fn),
    mainFrame: () => fakeMainFrame,
    video: () => null,
  };
  const fakeContext = { close: async () => {} };
  const driver = new VisualVerifyDriver(fakePage as never, {
    outDir: evDir,
    title: "Zero AC Test",
    envMeta: {
      envMode: "deployed",
      feUrl: "https://app.example.com",
      beUrl: "https://app.example.com",
      expectedApiOrigin: "https://app.example.com",
    },
  });
  await driver.init();
  listeners.get("response")?.({
    request: () => ({
      url: () => "https://app.example.com/",
      method: () => "GET",
      resourceType: () => "document",
      isNavigationRequest: () => true,
      frame: () => fakeMainFrame,
    }),
    status: () => 200,
  });
  await assert.rejects(() => driver.finalize(fakeContext as never), /Zero AC screenshots captured/);
  const allowedRes = await driver.finalize(fakeContext as never, { requireCaptures: false });
  assert.equal(allowedRes.captures.length, 0);

  // 3. Console: listEvidenceRuns supports .webp; POST /api/evidence/open never crashes server on bad opener;
  //    GET /api/openspec?layer=be selects beCwd; openspec-scaffold auto-syncs profile.verifyScript
  saveConfig(
    {
      evidenceRoot: evRoot,
      profiles: [
        {
          id: "dual",
          name: "Dual Repo",
          repo: "",
          envMode: "fullstack-local",
          feUrl: "",
          beUrl: "",
          feHealthUrl: "",
          beHealthUrl: "",
          feCmd: "",
          feCwd: feRepo,
          beCmd: "",
          beCwd: beRepo,
          verifyScript: "",
          storageState: "",
          ignoreOrigins: "",
          testCmd: "",
        },
      ],
      activeProfileId: "dual",
    },
    cfgPath
  );
  assert.deepEqual(listEvidenceRuns(evRoot)[0].screenshots, ["shot.webp"]);

  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;

  // 4. Slack webhook alert on FAIL usage log
  let webhookPayload = "";
  const webhookServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      webhookPayload = Buffer.concat(chunks).toString("utf-8");
      res.writeHead(200);
      res.end("ok");
    });
  });
  await new Promise<void>((r) => webhookServer.listen(0, "127.0.0.1", r));
  const whPort = (webhookServer.address() as AddressInfo).port;

  const prevOpener = process.env.PR_DELIVERY_FOLDER_OPENER;
  const prevWebhook = process.env.WORKFLOW_ERROR_WEBHOOK_URL;
  try {
    process.env.PR_DELIVERY_FOLDER_OPENER = "__nonexistent_opener_binary_xyz__";
    const badOpen = await fetch(`${base}/api/evidence/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: "run-1" }),
    });
    assert.equal(badOpen.status, 500);
    // Server must still be alive after opener spawn failure
    assert.equal((await fetch(`${base}/api/config`)).status, 200);

    const beOs = (await (await fetch(`${base}/api/openspec?layer=be`)).json()) as {
      initialized: boolean;
      projectDir: string;
    };
    assert.equal(beOs.initialized, true);
    assert.equal(beOs.projectDir, beRepo);

    const scaffoldOut = path.join(tmp, "auto-bound.mjs");
    const scRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "openspec-scaffold",
        params: { projectDir: REPO_ROOT, changeId: "visual-evidence-board", outPath: scaffoldOut },
      }),
    });
    assert.equal(scRes.status, 201);
    const { job } = (await scRes.json()) as { job: { id: string } };
    await (await fetch(`${base}/api/jobs/${job.id}/stream`)).text();
    const afterCfg = loadConfig(cfgPath);
    assert.equal(afterCfg.profiles[0].verifyScript, scaffoldOut);

    process.env.WORKFLOW_ERROR_WEBHOOK_URL = `http://127.0.0.1:${whPort}/hook`;
    await appendUsageLog(
      {
        task: "TASK-WH-1",
        type: "BE",
        mode: "verify",
        baselineMin: 20,
        durationMin: 5,
        stepsAuto: 9,
        status: "FAIL",
        note: "Invariant broken",
      },
      path.join(tmp, "wh-log.md")
    );
    assert.match(webhookPayload, /TASK-WH-1/);
    assert.match(webhookPayload, /Invariant broken/);
  } finally {
    if (prevOpener === undefined) delete process.env.PR_DELIVERY_FOLDER_OPENER;
    else process.env.PR_DELIVERY_FOLDER_OPENER = prevOpener;
    if (prevWebhook === undefined) delete process.env.WORKFLOW_ERROR_WEBHOOK_URL;
    else process.env.WORKFLOW_ERROR_WEBHOOK_URL = prevWebhook;
    await new Promise<void>((r) => webhookServer.close(() => r()));
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 11. v2.5.3 Critical Hardening Regressions ---
test("Regression (v2.5.3): GitHub upload skips .webm safely & --cleanup refuses deleting unbacked local media", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v253-upload-"));
  try {
    fs.writeFileSync(path.join(tmp, "AC-1.png"), Buffer.from("PNG_DATA"));
    fs.writeFileSync(path.join(tmp, "demo.webm"), Buffer.from("WEBM_DATA"));
    fs.writeFileSync(path.join(tmp, "empty.png"), Buffer.alloc(0));

    const filtered = filterGitHubUploadableFiles(tmp, ["AC-1.png", "demo.webm", "empty.png"], 1024);
    assert.deepEqual(
      filtered.validFiles.map((f) => f.rel),
      ["AC-1.png"]
    );
    assert.equal(filtered.skipped.length, 2);
    assert.match(filtered.skipped.find((s) => s.file === "demo.webm")?.reason || "", /does not support \.webm|do not support \.webm/i);
    assert.match(filtered.skipped.find((s) => s.file === "empty.png")?.reason || "", /Empty file/);

    const evidence = {
      runDir: tmp,
      screenshots: ["AC-1.png"],
      videoFile: "demo.webm",
      meta: null,
      networkProof: null,
      evidenceTableMd: "",
    };

    // Case A: PR-only upload without github-auth (0 files uploaded anywhere) -> MUST block cleanup
    const noMediaBacked = evaluateUploadCleanupSafety({
      evidence,
      backlogResult: null,
      githubResult: { uploadedUrls: {}, skipped: [] },
    });
    assert.equal(noMediaBacked.allowed, false);
    assert.deepEqual(noMediaBacked.unbackedFiles, ["AC-1.png", "demo.webm"]);

    // Case B: GitHub-only upload skipped demo.webm -> MUST block cleanup so local video isn't lost
    const webmUnbacked = evaluateUploadCleanupSafety({
      evidence,
      backlogResult: null,
      githubResult: {
        uploadedUrls: { "AC-1.png": "https://github.com/user-attachments/assets/abc-1" },
        skipped: [{ file: "demo.webm", reason: "Unsupported" }],
      },
    });
    assert.equal(webmUnbacked.allowed, false);
    assert.deepEqual(webmUnbacked.unbackedFiles, ["demo.webm"]);

    // Case C: Backlog skipped oversized video -> MUST block cleanup
    const backlogSkippedVideo = evaluateUploadCleanupSafety({
      evidence,
      backlogResult: {
        issueKey: "PROJ-1",
        commentId: 1,
        commentUrl: "https://demo.backlog.com/view/PROJ-1#comment-1",
        uploaded: [{ id: 10, name: "AC-1.png", size: 8, localPath: "AC-1.png" }],
        skipped: [{ file: "demo.webm", reason: "Exceeds limit" }],
      },
      githubResult: null,
    });
    assert.equal(backlogSkippedVideo.allowed, false);
    assert.deepEqual(backlogSkippedVideo.unbackedFiles, ["demo.webm"]);

    // Case D: Dual upload where Backlog archived BOTH AC-1.png & demo.webm while GitHub skipped .webm -> ALLOWED
    const dualBacked = evaluateUploadCleanupSafety({
      evidence,
      backlogResult: {
        issueKey: "PROJ-1",
        commentId: 2,
        commentUrl: "https://demo.backlog.com/view/PROJ-1#comment-2",
        uploaded: [
          { id: 10, name: "AC-1.png", size: 8, localPath: "AC-1.png" },
          { id: 11, name: "demo.webm", size: 9, localPath: "demo.webm" },
        ],
        skipped: [],
      },
      githubResult: {
        uploadedUrls: { "AC-1.png": "https://github.com/user-attachments/assets/abc-1" },
        skipped: [{ file: "demo.webm", reason: "Unsupported" }],
      },
    });
    assert.equal(dualBacked.allowed, true);
    assert.deepEqual(dualBacked.unbackedFiles, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.5.3): Non-TTY auth-save blocks unauthenticated login cookies & writes atomically (0600)", () => {
  assert.equal(isLoginPageUrl("https://github.com/login"), true);
  assert.equal(isLoginPageUrl("https://github.com/sessions/two-factor"), true);
  assert.equal(isLoginPageUrl("http://localhost:5173/auth/login"), true);
  assert.equal(isLoginPageUrl("https://github.com/org/repo/pull/12"), false);
  assert.equal(isLoginPageUrl("http://localhost:5173/dashboard"), false);

  const ghBaseline = {
    cookies: [
      { name: "_gh_sess", value: "anon1", domain: "github.com", path: "/" },
      { name: "logged_in", value: "no", domain: ".github.com", path: "/" },
    ],
    origins: [],
  };
  // Closing GitHub login window before authenticating MUST NOT count as progressed
  assert.equal(
    hasAuthStateProgressed({
      baseline: ghBaseline,
      current: {
        cookies: [
          { name: "_gh_sess", value: "anon2_rotated", domain: "github.com", path: "/" },
          { name: "logged_in", value: "no", domain: ".github.com", path: "/" },
        ],
        origins: [],
      },
      baselineUrl: "https://github.com/login",
      currentUrl: "https://github.com/sessions/two-factor",
    }),
    false
  );

  // Completing GitHub login redirects off /login and sets logged_in=yes + user_session -> MUST pass
  assert.equal(
    hasAuthStateProgressed({
      baseline: ghBaseline,
      current: {
        cookies: [
          { name: "logged_in", value: "yes", domain: ".github.com", path: "/" },
          { name: "user_session", value: "real_session_val", domain: "github.com", path: "/" },
        ],
        origins: [],
      },
      baselineUrl: "https://github.com/login",
      currentUrl: "https://github.com/",
    }),
    true
  );

  // SPA modal login on root URL: unchanged -> false; localStorage token written -> true
  assert.equal(
    hasAuthStateProgressed({
      baseline: { cookies: [{ name: "csrf", value: "1", domain: "localhost", path: "/" }], origins: [] },
      current: { cookies: [{ name: "csrf", value: "1", domain: "localhost", path: "/" }], origins: [] },
      baselineUrl: "http://localhost:5173/",
      currentUrl: "http://localhost:5173/",
    }),
    false
  );
  assert.equal(
    hasAuthStateProgressed({
      baseline: { cookies: [], origins: [] },
      current: {
        cookies: [],
        origins: [{ origin: "http://localhost:5173", localStorage: [{ name: "token", value: "jwt-ok" }] }],
      },
      baselineUrl: "http://localhost:5173/",
      currentUrl: "http://localhost:5173/",
    }),
    true
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v253-atomic-"));
  const target = path.join(tmp, "site.auth.json");
  try {
    writeFileAtomicSync(target, '{"cookies":[{"name":"a","value":"1"}]}\n', 0o600);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    }
    writeFileAtomicSync(target, '{"cookies":[{"name":"a","value":"2"}]}\n', 0o600);
    assert.match(fs.readFileSync(target, "utf-8"), /"value":"2"/);
    assert.deepEqual(fs.readdirSync(tmp), ["site.auth.json"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.5.3): Graceful shutdown kills stubborn jobs before exit, GHES profile fallback & untracked forbidden files", async () => {
  // 1. security-scan scanDirectory() catches untracked un-ignored .env/.pem/*.auth.json while respecting .gitignore
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v253-hard-"));
  const gitDir = path.join(tmp, "repo");
  const cfgPath = path.join(tmp, "config.json");
  const pidFile = path.join(tmp, "stubborn.pid");
  fs.mkdirSync(gitDir, { recursive: true });
  try {
    execFileSync("git", ["-C", gitDir, "init", "-q"]);
    fs.writeFileSync(path.join(gitDir, ".gitignore"), ".env.ignored\n");
    fs.writeFileSync(path.join(gitDir, ".env.ignored"), "PORT=3000\n");
    fs.writeFileSync(path.join(gitDir, ".env.example"), "PORT=3000\n");
    assert.equal(scanDirectory(gitDir).passed, true);

    // Untracked, un-ignored .env and site.auth.json MUST be caught before `git add .`
    fs.writeFileSync(path.join(gitDir, ".env"), "PORT=3000\n");
    fs.writeFileSync(path.join(gitDir, "site.auth.json"), "{}\n");
    const scanRes = scanDirectory(gitDir);
    assert.equal(scanRes.passed, false);
    assert.ok(scanRes.forbiddenFiles.includes(".env"));
    assert.ok(scanRes.forbiddenFiles.includes("site.auth.json"));
    assert.equal(scanRes.forbiddenFiles.includes(".env.ignored"), false);
    assert.equal(scanRes.forbiddenFiles.includes(".env.example"), false);

    // 2. Console runner pr-intake preserves GHES hostname when falling back to profile.repo URL
    const runnerOnly = new JobRunner({ repoRoot: REPO_ROOT, configPath: cfgPath });
    const cfg = loadConfig(cfgPath);
    const ghesSpec = runnerOnly.buildCommand(
      "pr-intake",
      { repo: "", prNumber: "" },
      cfg,
      { ...cfg.profiles[0], repo: "https://git.corp.local/team/api/pull/99" }
    );
    assert.ok(ghesSpec.args.includes("https://git.corp.local/team/api/pull/99"));

    // 3. closeServerGracefully MUST wait for stubborn SIGTERM-ignoring grandchild job (e.g. under dash/sh) to be SIGKILLed before onDone
    if (process.platform !== "win32") {
      // `; true` prevents /bin/sh from exec()-optimizing away the shell, exercising real grandchild process-group escalation
      const stubbornCmd = `node -e 'const fs=require("fs"); process.on("SIGTERM", ()=>{}); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(()=>{}, 10000);'; true`;
      saveConfig(
        {
          profiles: [{ ...cfg.profiles[0], feCwd: tmp, testCmd: stubbornCmd }],
          activeProfileId: cfg.profiles[0].id,
        },
        cfgPath
      );
      const { server, runner } = createConsoleServer({ configPath: cfgPath });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address() as AddressInfo;
      const runRes = await fetch(`http://127.0.0.1:${addr.port}/api/jobs/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run-tests" }),
      });
      assert.equal(runRes.status, 201);

      let childPid = 0;
      try {
        const deadline = Date.now() + 4000;
        while (!fs.existsSync(pidFile) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
        assert.ok(fs.existsSync(pidFile), "Stubborn job should write its PID");
        childPid = Number(fs.readFileSync(pidFile, "utf-8").trim());
        assert.ok(childPid > 0);

        await new Promise<void>((resolve) => closeServerGracefully(server, runner, resolve, { graceMs: 350 }));
        await new Promise((r) => setTimeout(r, 100));

        let alive = true;
        try {
          process.kill(childPid, 0);
        } catch {
          alive = false;
        }
        assert.equal(alive, false, `Stubborn grandchild pid ${childPid} survived closeServerGracefully!`);
      } finally {
        if (childPid > 0) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            // already dead
          }
        }
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- 12. v2.6.0 Complete P2 Hardening & Full Console/CLI Parity Regressions ---
test("Regression (v2.6.0): Static FE fetches ignored by --require-api-calls, PR latest review state, tracked openspec guard & expanded secret patterns", () => {
  // 1. Static asset fetches on feOrigin (e.g. /locales/en.json, /@vite/client) MUST NOT falsely satisfy --require-api-calls
  assert.equal(isStaticAssetFetch("/locales/en.json"), true);
  assert.equal(isStaticAssetFetch("/@vite/client"), true);
  assert.equal(isStaticAssetFetch("/api/v1/users"), false);

  const onlyStaticFe = auditNetworkOrigin(
    [
      { method: "GET", origin: "http://localhost:5173", pathname: "/locales/en.json", isApi: true, status: 200 },
      { method: "GET", origin: "http://localhost:5173", pathname: "/assets/logo.svg", isApi: true, status: 200 },
    ],
    {
      envMode: "fullstack-local",
      expectedApiOrigin: "http://localhost:8080",
      feOrigin: "http://localhost:5173",
      requireApiCalls: true,
    }
  );
  assert.equal(onlyStaticFe.totalApiCalls, 0);
  assert.equal(onlyStaticFe.missingApiCalls, true);
  assert.equal(onlyStaticFe.originValid, false);

  // Proxied /api/ calls on feOrigin STILL count as real API calls
  const proxiedApi = auditNetworkOrigin(
    [{ method: "GET", origin: "http://localhost:5173", pathname: "/api/orders", isApi: true, status: 200 }],
    {
      envMode: "fullstack-local",
      expectedApiOrigin: "http://localhost:8080",
      feOrigin: "http://localhost:5173",
      requireApiCalls: true,
    }
  );
  assert.equal(proxiedApi.totalApiCalls, 1);
  assert.equal(proxiedApi.originValid, true);

  // 2. PR Intake only surfaces active CHANGES_REQUESTED (not stale ones superseded by later APPROVED from same reviewer)
  const supersededReview = evaluatePrGates({
    ...makePr(),
    reviews: {
      nodes: [
        { state: "CHANGES_REQUESTED", body: "Old nitpick", author: { login: "alice" } },
        { state: "APPROVED", body: "Looks great now!", author: { login: "alice" } },
        { state: "CHANGES_REQUESTED", body: "Still needs fix", author: { login: "bob" } },
      ],
    },
    reviewDecision: "CHANGES_REQUESTED",
  });
  assert.equal(supersededReview.changeRequestReviews.length, 1);
  assert.equal(supersededReview.changeRequestReviews[0].author, "bob");

  // 3. Expanded generic secret patterns catch GITHUB_TOKEN, AUTH_TOKEN, DB_PASSWORD without false positives
  assert.ok(scanTextForSecrets('GITHUB_TOKEN="AbCdEfGhIjKlMnOpQrSt"', "a.ts").length >= 1);
  assert.ok(scanTextForSecrets('const authToken = "AbCdEfGhIjKlMnOpQrSt";', "b.ts").length >= 1);
  assert.ok(scanTextForSecrets("DB_PASSWORD=SuperSecretPass12345", ".env.prod").length >= 1);
  assert.equal(scanTextForSecrets("const authToken = process.env.AUTH_TOKEN;", "c.ts").length, 0);

  // 4. initOpenSpecLocal MUST skip .git/info/exclude when openspec/ is already tracked by Git
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v260-tracked-os-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    execFileSync("git", ["-C", tmp, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", tmp, "config", "user.name", "Test"]);
    fs.mkdirSync(path.join(tmp, "openspec"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "openspec", "config.yaml"), "schema: spec-driven\n");
    execFileSync("git", ["-C", tmp, "add", "openspec/config.yaml"]);
    execFileSync("git", ["-C", tmp, "commit", "-qm", "track openspec"]);

    const initRes = initOpenSpecLocal(tmp);
    assert.equal(initRes.alreadyInitialized, true);
    assert.equal(initRes.excludeAdded, false);
    assert.equal(initRes.excludeSkippedTracked, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.6.0): Multi-repo test auto-detect, oversized Backlog attachment warning, Console PR Reply/Comment/Upload options & POST /api/logs", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v260-console-"));
  const feRepo = path.join(tmp, "fe-app");
  const beRepo = path.join(tmp, "be-java");
  const pyRepo = path.join(tmp, "be-py");
  const cfgPath = path.join(tmp, "config.json");
  const logPath = path.join(tmp, "usage.md");
  const evRoot = path.join(tmp, "evidence");
  const runDir = path.join(evRoot, "run-1");

  fs.mkdirSync(feRepo, { recursive: true });
  fs.mkdirSync(beRepo, { recursive: true });
  fs.mkdirSync(pyRepo, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  fs.writeFileSync(path.join(feRepo, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
  fs.writeFileSync(path.join(feRepo, "yarn.lock"), "");
  fs.writeFileSync(path.join(beRepo, "gradlew"), "#!/bin/sh\n");
  fs.writeFileSync(path.join(pyRepo, "pyproject.toml"), "[tool.pytest.ini_options]\n");

  try {
    // 1. Multi-language test command auto-detection
    assert.equal(detectProjectTestCommand(feRepo), "yarn test");
    assert.equal(detectProjectTestCommand(beRepo), process.platform === "win32" ? "gradlew.bat test" : "./gradlew test");
    assert.equal(detectProjectTestCommand(pyRepo), "pytest");

    // 2. Oversized Backlog attachment records explicit skippedReason & renders in Markdown
    const skippedRes = await downloadBacklogAttachments(
      { spaceHost: "demo.backlog.com", spaceOrigin: "https://demo.backlog.com", issueKey: "PROJ-1" },
      "fake-key",
      [{ id: 1, name: "huge-recording.mp4", size: 25 * 1024 * 1024 }],
      path.join(tmp, "atts")
    );
    assert.match(skippedRes[0].skippedReason || "", /20MB/);
    const ticketMd = formatTicketMarkdown({ issueKey: "PROJ-1", summary: "Big file", attachments: skippedRes });
    assert.match(ticketMd, /skipped: exceeds 20MB/);

    // 3. Console runner builds pr-reply, ticket comment/attachments, multi-repo run-tests & upload --max-file-mb/--headed
    const cfg = saveConfig(
      {
        evidenceRoot: evRoot,
        usageLogFile: logPath,
        integrations: { backlogSpaceHost: "demo.backlog.com", backlogApiKey: "k" },
        profiles: [
          {
            id: "multi",
            name: "Multi Repo",
            repo: "org/app",
            envMode: "fullstack-local",
            feUrl: "",
            beUrl: "",
            feHealthUrl: "",
            beHealthUrl: "",
            feCmd: "",
            feCwd: feRepo,
            beCmd: "",
            beCwd: beRepo,
            verifyScript: "",
            storageState: "",
            ignoreOrigins: "",
            feTestCmd: "",
            beTestCmd: "",
            testCmd: "",
          },
        ],
        activeProfileId: "multi",
      },
      cfgPath
    );
    const runner = new JobRunner({ repoRoot: REPO_ROOT, configPath: cfgPath });
    const profile = cfg.profiles[0];

    const feTestSpec = runner.buildCommand("run-tests", { repoLayer: "fe" }, cfg, profile);
    assert.equal(feTestSpec.cmd, "yarn test");
    assert.equal(feTestSpec.cwd, feRepo);

    const beTestSpec = runner.buildCommand("run-tests", { repoLayer: "be" }, cfg, profile);
    assert.equal(beTestSpec.cmd, process.platform === "win32" ? "gradlew.bat test" : "./gradlew test");
    assert.equal(beTestSpec.cwd, beRepo);

    const replySpec = runner.buildCommand(
      "pr-reply",
      { threadId: "PRRT_abc123", body: "Fixed in abc", resolve: true, hostname: "git.corp.local" },
      cfg,
      profile
    );
    assert.ok(replySpec.args.includes("reply"));
    assert.ok(replySpec.args.includes("--resolve"));
    assert.ok(replySpec.args.includes("git.corp.local"));

    const commentSpec = runner.buildCommand("ticket-fetch", { ticket: "PROJ-10", comment: "Q&A posted" }, cfg, profile);
    assert.ok(commentSpec.args.includes("--comment"));
    assert.ok(commentSpec.args.includes("Q&A posted"));

    const uploadSpec = runner.buildCommand(
      "evidence-upload",
      { runId: "run-1", pr: "org/app#5", maxFileMb: 25, headed: true },
      cfg,
      profile
    );
    assert.ok(uploadSpec.args.includes("--max-file-mb"));
    assert.ok(uploadSpec.args.includes("25"));
    assert.ok(uploadSpec.args.includes("--headed"));

    // 4. Console POST /api/logs appends structured usage log and GET /api/logs returns updated summary
    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const postRes = await fetch(`${base}/api/logs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          task: "PROJ-260",
          type: "FULLSTACK",
          mode: "task",
          baselineMin: 40,
          durationMin: 12,
          stepsAuto: 9,
          status: "PASS",
          note: "Logged via Console UI",
        }),
      });
      assert.equal(postRes.status, 201);
      const logsData = (await (await fetch(`${base}/api/logs`)).json()) as {
        rows: Array<{ task: string; status: string }>;
        summary: { totalRuns: number; totalTimeSavedMin: number };
      };
      assert.equal(logsData.summary.totalRuns, 1);
      assert.equal(logsData.summary.totalTimeSavedMin, 28);
      assert.equal(logsData.rows[0].task, "PROJ-260");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.6.0): Multi-App Registry (advertiser/publisher/admin), Wrong-App Guard, multi-origin audit & Console multi-app routing", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v260-multiapp-"));
  const advDir = path.join(tmp, "advertiser");
  const pubDir = path.join(tmp, "publisher");
  const admDir = path.join(tmp, "admin");
  const beDir = path.join(tmp, "backend");
  const cfgPath = path.join(tmp, "config.json");
  for (const d of [advDir, pubDir, admDir, beDir]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(admDir, "openspec", "changes"), { recursive: true });

  // Spin up live mock HTTP server for admin only so health-check reports admin UP and others DOWN
  const adminSrv = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end("admin-ok");
  });
  await new Promise<void>((r) => adminSrv.listen(0, "127.0.0.1", r));
  const adminPort = (adminSrv.address() as AddressInfo).port;

  try {
    const cfg = saveConfig(
      {
        profiles: [
          {
            id: "adplatform",
            name: "AdPlatform",
            repo: "org/adplatform",
            envMode: "fullstack-local",
            portPolicy: "ephemeral",
            feUrl: "",
            beUrl: "http://127.0.0.1:59960",
            feHealthUrl: "",
            beHealthUrl: "",
            feCmd: "",
            feCwd: "",
            beCmd: "",
            beCwd: beDir,
            verifyScript: "/tmp/cross-portal.mjs",
            storageState: "",
            ignoreOrigins: "",
            testCmd: "",
            apps: [
              { id: "advertiser", name: "Advertiser", url: "http://127.0.0.1:59961", healthUrl: "", cmd: "", cwd: advDir, storageState: "~/.adv.auth.json", testCmd: "yarn test:adv", repo: "" },
              { id: "publisher", name: "Publisher", url: "http://127.0.0.1:59962", healthUrl: "", cmd: "", cwd: pubDir, storageState: "~/.pub.auth.json", testCmd: "yarn test:pub", repo: "" },
              { id: "admin", name: "Admin", url: `http://127.0.0.1:${adminPort}`, healthUrl: "", cmd: "", cwd: admDir, storageState: "~/.adm.auth.json", testCmd: "yarn test:adm", repo: "" },
            ],
          },
        ],
        activeProfileId: "adplatform",
      },
      cfgPath
    );

    const profile = cfg.profiles[0];
    assert.equal(resolveProfileApps(profile).length, 3);
    assert.equal(resolveProfileApp(profile, "admin").cwd, admDir);
    // Wrong-App Guard: requesting unconfigured app MUST block, never fall back to publisher
    assert.throws(() => resolveProfileApp(profile, "billing"), /\[BLOCKED\] App 'billing' is not configured/);

    // Multi-origin network audit allows proxied API calls from advertiser + publisher + admin, rejects rogue BE
    const multiOk = auditNetworkOrigin(
      [
        { method: "POST", origin: "http://localhost:5173", pathname: "/api/campaigns", isApi: true, status: 201 },
        { method: "POST", origin: "http://localhost:5175", pathname: "/api/approve", isApi: true, status: 200 },
        { method: "GET", origin: "http://localhost:5174", pathname: "/api/placements", isApi: true, status: 200 },
      ],
      {
        envMode: "fullstack-local",
        expectedApiOrigin: "http://localhost:8080",
        feOrigins: ["http://localhost:5173", "http://localhost:5174", "http://localhost:5175"],
        requireApiCalls: true,
      }
    );
    assert.equal(multiOk.originValid, true);
    assert.equal(multiOk.totalApiCalls, 3);

    const multiRogue = auditNetworkOrigin(
      [{ method: "GET", origin: "https://rogue-dev.example.com", pathname: "/api/leak", isApi: true, status: 200 }],
      {
        envMode: "fullstack-local",
        expectedApiOrigin: "http://localhost:8080",
        feOrigins: ["http://localhost:5173", "http://localhost:5175"],
      }
    );
    assert.equal(multiRogue.originValid, false);

    // JobRunner routes multi-app verify, per-app auth-save, per-app run-tests & Wrong-App Guard
    const runner = new JobRunner({ repoRoot: REPO_ROOT, configPath: cfgPath });
    const verifySpec = runner.buildCommand("visual-verify-run", { apps: ["advertiser", "admin"], portPolicy: "ephemeral" }, cfg, profile);
    assert.ok(verifySpec.args.includes("--apps"));
    assert.ok(verifySpec.args.includes("advertiser,admin"));
    assert.ok(verifySpec.args.includes("--port-policy"));
    assert.ok(verifySpec.args.includes("ephemeral"));
    assert.throws(() => runner.buildCommand("visual-verify-run", { apps: ["nonexistent"] }, cfg, profile), /\[BLOCKED\]/);

    const admTestSpec = runner.buildCommand("run-tests", { repoLayer: "admin" }, cfg, profile);
    assert.equal(admTestSpec.cmd, "yarn test:adm");
    assert.equal(admTestSpec.cwd, admDir);

    const pubAuthSpec = runner.buildCommand("auth-save", { appId: "publisher" }, cfg, profile);
    assert.ok(pubAuthSpec.args.includes("http://127.0.0.1:59962"));

    // Console /api/health-check & /api/openspec?layer=admin
    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const hc = (await (
        await fetch(`${base}/api/health-check`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ profileId: "adplatform" }),
        })
      ).json()) as { apps: Array<{ id: string; ok: boolean }> };
      assert.equal(hc.apps.length, 3);
      assert.equal(hc.apps.find((a) => a.id === "admin")?.ok, true);
      assert.equal(hc.apps.find((a) => a.id === "advertiser")?.ok, false);

      const admOs = (await (await fetch(`${base}/api/openspec?layer=admin`)).json()) as {
        initialized: boolean;
        projectDir: string;
      };
      assert.equal(admOs.initialized, true);
      assert.equal(admOs.projectDir, admDir);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    await new Promise<void>((r) => adminSrv.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.6.0): Port Ownership Guard blocks foreign-branch port collisions in strict mode & isolates parallel runs in ephemeral mode", async () => {
  if (process.platform === "win32") return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v260-ports-"));
  const branchA = path.join(tmp, "branch-A-advertiser");
  const branchB = path.join(tmp, "branch-B-advertiser");
  const beDir = path.join(tmp, "backend");
  for (const d of [branchA, branchB, beDir]) fs.mkdirSync(d, { recursive: true });

  const portA = await allocateFreePort("127.0.0.1");
  const bePort = await allocateFreePort("127.0.0.1");

  // Spawn a separate process in branchA listening on portA (simulating another sub-agent on Branch A)
  const serverScript = `const http=require("http");const s=http.createServer((_,r)=>{r.writeHead(200);r.end("ok")});s.listen(Number(process.env.PORT),"127.0.0.1");`;
  const branchAProc = spawn("node", ["-e", serverScript], {
    cwd: branchA,
    env: { ...process.env, PORT: String(portA) },
    stdio: "ignore",
  });
  const beProc = spawn("node", ["-e", serverScript], {
    cwd: beDir,
    env: { ...process.env, PORT: String(bePort) },
    stdio: "ignore",
  });

  try {
    // Wait until both mock servers are listening
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const okA = await fetch(`http://127.0.0.1:${portA}`).then((r) => r.ok).catch(() => false);
      const okB = await fetch(`http://127.0.0.1:${bePort}`).then((r) => r.ok).catch(() => false);
      if (okA && okB) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // 1. Strict mode from branchB targeting branchA's port MUST hard-block (never silently verify Branch A!)
    const strictForeign = new EnvOrchestrator({
      envMode: "fullstack-local",
      portPolicy: "strict",
      feUrl: `http://127.0.0.1:${portA}`,
      feCwd: branchB,
      beUrl: `http://127.0.0.1:${bePort}`,
      beCwd: beDir,
    });
    await assert.rejects(() => strictForeign.prepare(), /\[BLOCKED\] Port .* occupied by PID/);
    await strictForeign.teardown();

    // 2. Strict mode from branchA (same cwd) MUST reuse cleanly
    const strictSame = new EnvOrchestrator({
      envMode: "fullstack-local",
      portPolicy: "strict",
      feUrl: `http://127.0.0.1:${portA}`,
      feCwd: branchA,
      beUrl: `http://127.0.0.1:${bePort}`,
      beCwd: beDir,
    });
    const sameMeta = await strictSame.prepare();
    assert.equal(sameMeta.feUrl, `http://127.0.0.1:${portA}`);
    await strictSame.teardown();

    // 3. Ephemeral mode from branchB allocates isolated free ports cleanly without colliding with Branch A
    const ephCmd = `node -e '${serverScript}'`;
    const ephemeralOrch = new EnvOrchestrator({
      envMode: "fullstack-local",
      portPolicy: "ephemeral",
      beUrl: `http://127.0.0.1:${bePort}`,
      beCmd: ephCmd,
      beCwd: beDir,
      apps: [{ id: "advertiser", url: `http://127.0.0.1:${portA}`, cmd: ephCmd, cwd: branchB }],
    });
    try {
      const ephMeta = await ephemeralOrch.prepare();
      assert.notEqual(ephMeta.apps?.advertiser?.url, `http://127.0.0.1:${portA}`);
      assert.notEqual(ephMeta.beUrl, `http://127.0.0.1:${bePort}`);
      const liveRes = await fetch(ephMeta.apps!.advertiser.url);
      assert.equal(liveRes.status, 200);
    } finally {
      await ephemeralOrch.teardown();
    }
  } finally {
    try { branchAProc.kill("SIGKILL"); } catch {}
    try { beProc.kill("SIGKILL"); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.6.0): Redesigned Console UI contains zero 'AI' branding and wires multi-app & port-policy controls", () => {
  const pubDir = path.join(REPO_ROOT, "src", "console", "public");
  for (const file of ["index.html", "app.js", "styles.css"]) {
    const content = fs.readFileSync(path.join(pubDir, file), "utf-8");
    assert.equal(/\bAI\b/.test(content), false, `Found forbidden 'AI' wording in Console UI file: ${file}`);
  }
  const html = fs.readFileSync(path.join(pubDir, "index.html"), "utf-8");
  for (const id of ["verify-apps-chips", "run-port-policy", "apps-registry-list", "evidence-compare-select", "unsaved-bar"]) {
    assert.ok(html.includes(`id="${id}"`), `Expected redesigned Console UI element #${id}`);
  }
});

// --- 13. v2.6.1 Deep Audit Hardening Regressions ---
test("Regression (v2.6.1): Ephemeral storageState remapping, switchApp cookie isolation & multi-app Markdown reports", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v261-auth-"));
  try {
    const authFile = path.join(tmp, "admin.auth.json");
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        cookies: [
          {
            name: "sid",
            value: "admin-cookie",
            domain: "127.0.0.1",
            path: "/",
            expires: -1,
            httpOnly: true,
            secure: false,
            sameSite: "Lax",
          },
        ],
        origins: [
          { origin: "http://localhost:5175", localStorage: [{ name: "jwt", value: "tok-admin" }] },
          { origin: "https://cdn.example.com", localStorage: [{ name: "pref", value: "1" }] },
        ],
      }),
      "utf-8"
    );

    const remapped = loadRemappedStorageState(authFile, "http://127.0.0.1:49888", "http://localhost:5175");
    assert.equal(remapped.cookies.length, 1);
    assert.equal(remapped.origins[0].origin, "http://127.0.0.1:49888");
    assert.equal(remapped.origins[0].localStorage[0].value, "tok-admin");
    assert.equal(remapped.origins[1].origin, "https://cdn.example.com");

    assert.throws(() => loadRemappedStorageState(path.join(tmp, "missing.auth.json"), "http://127.0.0.1:49888"), /Storage state not found/);

    const badJson = path.join(tmp, "bad.auth.json");
    fs.writeFileSync(badJson, "{not-json", "utf-8");
    assert.throws(() => loadRemappedStorageState(badJson, "http://127.0.0.1:49888"), /Invalid storage state JSON/);

    // Verify driver.switchApp cookie isolation, initial-app preservation & addInitScript deduplication
    let clearCookiesCalls = 0;
    let addCookiesCalls = 0;
    let addInitScriptCalls = 0;
    const gotos: string[] = [];
    const fakeContext = {
      clearCookies: async () => {
        clearCookiesCalls += 1;
      },
      addCookies: async () => {
        addCookiesCalls += 1;
      },
      close: async () => {},
    };
    const fakePage = {
      context: () => fakeContext,
      addInitScript: async () => {
        addInitScriptCalls += 1;
      },
      evaluate: async () => {},
      waitForTimeout: async () => {},
      goto: async (u: string) => {
        gotos.push(u);
      },
      on: () => {},
      mainFrame: () => ({}),
      video: () => null,
    };

    const envMeta = {
      envMode: "fullstack-local" as const,
      portPolicy: "ephemeral" as const,
      feUrl: "http://127.0.0.1:49801",
      beUrl: "http://127.0.0.1:49800",
      expectedApiOrigin: "http://127.0.0.1:49800",
      feOrigins: ["http://127.0.0.1:49801", "http://127.0.0.1:49802", "http://127.0.0.1:49803"],
      apps: {
        advertiser: {
          id: "advertiser",
          url: "http://127.0.0.1:49801",
          origin: "http://127.0.0.1:49801",
          originalOrigin: "http://localhost:5173",
        },
        publisher: {
          id: "publisher",
          url: "http://127.0.0.1:49802",
          origin: "http://127.0.0.1:49802",
          originalOrigin: "http://localhost:5174",
        },
        admin: {
          id: "admin",
          url: "http://127.0.0.1:49803",
          origin: "http://127.0.0.1:49803",
          originalOrigin: "http://localhost:5175",
          storageState: authFile,
        },
        broken: {
          id: "broken",
          url: "http://127.0.0.1:49804",
          origin: "http://127.0.0.1:49804",
          originalOrigin: "http://localhost:5176",
          storageState: path.join(tmp, "does-not-exist.auth.json"),
        },
      },
    };

    const driver = new VisualVerifyDriver(fakePage as never, {
      outDir: path.join(tmp, "ev"),
      title: "Multi-App Auth Test",
      envMeta,
    });
    // Staying on initial app 'advertiser' MUST NOT wipe manual cookies
    await driver.switchApp("advertiser", { routePath: "/campaigns" });
    assert.equal(clearCookiesCalls, 0);
    assert.equal(gotos[0], "http://127.0.0.1:49801/campaigns");

    // Switching to 'publisher' (no storageState) MUST clear advertiser cookies
    await driver.switchApp("publisher", { routePath: "/zones" });
    assert.equal(clearCookiesCalls, 1);

    // Switching to 'admin' injects storageState once; switching away & back MUST NOT stack duplicate initScripts
    await driver.switchApp("admin");
    assert.equal(clearCookiesCalls, 2);
    assert.equal(addCookiesCalls, 1);
    assert.equal(addInitScriptCalls, 1);

    await driver.switchApp("publisher");
    await driver.switchApp("admin");
    assert.equal(addCookiesCalls, 2);
    assert.equal(addInitScriptCalls, 1, "addInitScript must be deduplicated per origin/storageState");

    // Missing storageState on target app MUST throw loudly
    await assert.rejects(() => driver.switchApp("broken"), /Storage state not found/);

    // Multi-app evidence markdown reports MUST list all apps (not just apps[0])
    const localMd = buildEvidenceTableMarkdown({
      title: "Cross-Portal Run",
      captures: [{ acId: "AC-1", caption: "Publisher sees ad", passed: true, relativePath: "AC-1.png" }],
      envMeta,
    });
    assert.match(localMd, /Frontend Apps \(4\)/);
    assert.match(localMd, /`advertiser` \(`http:\/\/127\.0\.0\.1:49801`\)/);
    assert.match(localMd, /`publisher` \(`http:\/\/127\.0\.0\.1:49802`\)/);
    assert.match(localMd, /`admin` \(`http:\/\/127\.0\.0\.1:49803`\)/);

    const uploadedMd = renderUploadedEvidenceMarkdown({
      evidence: {
        runDir: tmp,
        screenshots: ["AC-1.png"],
        videoFile: null,
        meta: { title: "Cross-Portal Run", captures: [{ acId: "AC-1", caption: "ok", passed: true, relativePath: "AC-1.png" }] },
        networkProof: { environment: envMeta, audit: null },
        evidenceTableMd: localMd,
      },
      target: "github",
    });
    assert.match(uploadedMd, /Frontend Apps \(4\)/);
    assert.match(uploadedMd, /`publisher` \(`http:\/\/127\.0\.0\.1:49802`\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.6.1): Port Ownership Guard rejects root/home/null cwds, blocks & reclaims unhealthy ports, and saveConfig writes atomically", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v261-port-"));
  const repoA = path.join(tmp, "repo-a");
  const repoSub = path.join(repoA, "packages", "web");
  const repoB = path.join(tmp, "repo-b");
  for (const d of [repoA, repoSub, repoB]) fs.mkdirSync(d, { recursive: true });

  try {
    // 1. isCwdMatchingTarget hardening
    const fsRoot = path.parse(repoA).root;
    assert.equal(isCwdMatchingTarget(fsRoot, repoA), false, "Filesystem root must never match a repo cwd");
    assert.equal(isCwdMatchingTarget(os.homedir(), repoA), false, "Home directory must never match a repo cwd");
    assert.equal(isCwdMatchingTarget(null, repoA), false, "Unreadable/null owner cwd must not match explicit expected cwd");
    assert.equal(isCwdMatchingTarget(null, undefined), true, "No expected cwd means no restriction");
    assert.equal(isCwdMatchingTarget(repoSub, repoA), true, "Subdirectory inside monorepo matches");
    assert.equal(isCwdMatchingTarget(repoB, repoA), false, "Sibling repo must not match");

    // 2. Atomic saveConfig leaves zero .tmp files and sets mode 0600
    const cfgPath = path.join(tmp, "cfg.json");
    saveConfig({ activeProfileId: "default" }, cfgPath);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    }
    const leftovers = fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp"));
    assert.equal(leftovers.length, 0);

    // 3. Occupied port returning HTTP 503 (unhealthy) MUST still be caught in strict mode & reclaimed in replace mode
    if (process.platform !== "win32") {
      const badPort = await allocateFreePort("127.0.0.1");
      const bePort = await allocateFreePort("127.0.0.1");
      const badScript = `const http=require("http");http.createServer((_,r)=>{r.writeHead(503);r.end("broken")}).listen(Number(process.env.PORT),"127.0.0.1");`;
      const goodScript = `const http=require("http");http.createServer((_,r)=>{r.writeHead(200);r.end("healthy")}).listen(Number(process.env.PORT),"127.0.0.1");`;
      const badProc = spawn("node", ["-e", badScript], {
        cwd: repoB,
        env: { ...process.env, PORT: String(badPort) },
        stdio: "ignore",
      });
      const beProc = spawn("node", ["-e", goodScript], {
        cwd: repoA,
        env: { ...process.env, PORT: String(bePort) },
        stdio: "ignore",
      });

      try {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const s1 = await fetch(`http://127.0.0.1:${badPort}`).then((r) => r.status).catch(() => 0);
          const s2 = await fetch(`http://127.0.0.1:${bePort}`).then((r) => r.status).catch(() => 0);
          if (s1 === 503 && s2 === 200) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        // Strict mode MUST hard-block on occupied 503 port instead of spawning into EADDRINUSE
        const strictOrch = new EnvOrchestrator({
          envMode: "fullstack-local",
          portPolicy: "strict",
          feUrl: `http://127.0.0.1:${badPort}`,
          feCmd: `node -e '${goodScript}'`,
          feCwd: repoA,
          beUrl: `http://127.0.0.1:${bePort}`,
          beCwd: repoA,
        });
        await assert.rejects(() => strictOrch.prepare(), /\[BLOCKED\] Port .* already occupied by PID/);
        await strictOrch.teardown();

        // Replace mode MUST terminate the broken 503 process and start the healthy server on the exact port
        const replaceOrch = new EnvOrchestrator({
          envMode: "fullstack-local",
          portPolicy: "replace",
          feUrl: `http://127.0.0.1:${badPort}`,
          feCmd: `node -e '${goodScript}'`,
          feCwd: repoA,
          beUrl: `http://127.0.0.1:${bePort}`,
          beCwd: repoA,
        });
        try {
          const meta = await replaceOrch.prepare();
          assert.equal(meta.feUrl, `http://127.0.0.1:${badPort}`);
          const res = await fetch(`http://127.0.0.1:${badPort}`);
          assert.equal(res.status, 200);
          assert.equal(await res.text(), "healthy");
        } finally {
          await replaceOrch.teardown();
        }
      } finally {
        try { badProc.kill("SIGKILL"); } catch {}
        try { beProc.kill("SIGKILL"); } catch {}
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.6.1): Strict app working-dir isolation, per-app PR repo routing, live health body.apps & CLI profile guard", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v261-console-"));
  const advDir = path.join(tmp, "adv");
  const evRoot = path.join(tmp, "evidence");
  const runDir = path.join(evRoot, "run-del-1");
  fs.mkdirSync(advDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "evidence-table.md"), "# ok\n", "utf-8");

  const cfgPath = path.join(tmp, "config.json");
  const cfg = saveConfig(
    {
      evidenceRoot: evRoot,
      activeProfileId: "multi",
      profiles: [
        {
          id: "multi",
          name: "Multi App Strict",
          repo: "org/default-repo",
          envMode: "fe-local-be-dev",
          portPolicy: "strict",
          feUrl: "",
          beUrl: "https://dev-api.example.com",
          feHealthUrl: "",
          beHealthUrl: "",
          feCmd: "",
          feCwd: "",
          beCmd: "",
          beCwd: "",
          verifyScript: path.join(tmp, "v.mjs"),
          storageState: "",
          ignoreOrigins: "",
          testCmd: "",
          apps: [
            {
              id: "advertiser",
              name: "Advertiser",
              url: "http://localhost:5173",
              healthUrl: "",
              cmd: "",
              cwd: advDir,
              storageState: "",
              testCmd: "",
              repo: "org/advertiser-fe",
            },
            {
              id: "admin",
              name: "Admin",
              url: "http://localhost:5175",
              healthUrl: "",
              cmd: "",
              cwd: "", // intentionally missing
              storageState: "",
              testCmd: "",
              repo: "org/admin-fe",
            },
          ],
        },
        {
          id: "blank-urls",
          name: "Blank App URLs",
          repo: "",
          envMode: "deployed",
          feUrl: "",
          beUrl: "",
          feHealthUrl: "",
          beHealthUrl: "",
          feCmd: "",
          feCwd: "",
          beCmd: "",
          beCwd: "",
          verifyScript: path.join(tmp, "v.mjs"),
          storageState: "",
          ignoreOrigins: "",
          testCmd: "",
          apps: [
            { id: "empty", name: "Empty", url: "", healthUrl: "", cmd: "", cwd: "", storageState: "", testCmd: "", repo: "" },
          ],
        },
      ],
    },
    cfgPath
  );

  const liveSrv = http.createServer((_, res) => {
    res.writeHead(200);
    res.end("ok");
  });
  await new Promise<void>((r) => liveSrv.listen(0, "127.0.0.1", r));
  const livePort = (liveSrv.address() as AddressInfo).port;

  const { server, runner } = createConsoleServer({ configPath: cfgPath });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Strict dir resolution refuses falling back from admin (missing cwd) to advertiser
    assert.throws(
      () => resolveProfileProjectDir(cfg.profiles[0], REPO_ROOT, "admin", { strict: true }),
      /\[BLOCKED\] App 'admin' has no Working Directory configured/
    );

    // 2. GET /api/openspec?layer=admin surfaces missingWorkingDir instead of silently showing advertiser
    const adminOs = (await (await fetch(`${base}/api/openspec?layer=admin`)).json()) as {
      initialized: boolean;
      missingWorkingDir?: boolean;
      appId?: string;
    };
    assert.equal(adminOs.initialized, false);
    assert.equal(adminOs.missingWorkingDir, true);
    assert.equal(adminOs.appId, "admin");

    // 3. pr-intake routes to per-app repo when repoLayer selects an app
    const intakeSpec = runner.buildCommand("pr-intake", { repoLayer: "admin", prNumber: 77 }, cfg, cfg.profiles[0]);
    assert.ok(intakeSpec.args.includes("org/admin-fe"));
    assert.ok(intakeSpec.args.includes("77"));

    // 4. visual-verify-run rejects profile where all apps[] have empty URLs
    assert.throws(
      () => runner.buildCommand("visual-verify-run", {}, cfg, cfg.profiles[1]),
      /No configured frontend apps have a URL/
    );

    // 5. POST /api/health-check honors unsaved body.apps override
    const hcRes = (await (
      await fetch(`${base}/api/health-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: "multi",
          apps: [{ id: "live-unsaved", name: "Live Unsaved", url: `http://127.0.0.1:${livePort}` }],
        }),
      })
    ).json()) as { apps: Array<{ id: string; ok: boolean }> };
    assert.equal(hcRes.apps.length, 1);
    assert.equal(hcRes.apps[0].id, "live-unsaved");
    assert.equal(hcRes.apps[0].ok, true);

    // 6. CLI --profile guard rejects nonexistent profile cleanly
    const dummyScript = path.join(tmp, "v.mjs");
    fs.writeFileSync(dummyScript, "export async function run() {}\n", "utf-8");
    let cliErr = "";
    try {
      execFileSync("node", [CLI, "verify", dummyScript, "--env-mode", "deployed", "--profile", "does-not-exist", "--apps", "advertiser"], {
        env: { ...process.env, PR_DELIVERY_CONFIG_FILE: cfgPath },
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      cliErr = String((e as { stderr?: string }).stderr || (e as Error).message);
    }
    assert.match(cliErr, /\[BLOCKED\] Profile 'does-not-exist' not found/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => liveSrv.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.6.2): Loopback cookie domain remap, exception-safe prepare() cleanup, same-origin switchApp isolation & Console strict guards", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v262-hardening-"));
  try {
    // 1. loadRemappedStorageState remaps loopback cookie domain localhost -> 127.0.0.1 while leaving external cookies untouched
    const authFile = path.join(tmp, "loopback.auth.json");
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        cookies: [
          { name: "sid", value: "v1", domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" },
          { name: "ext", value: "v2", domain: ".example.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" },
        ],
        origins: [{ origin: "http://localhost:5173", localStorage: [{ name: "jwt", value: "tok" }] }],
      }),
      "utf-8"
    );
    const remapped = loadRemappedStorageState(authFile, "http://127.0.0.1:49999", "http://localhost:5173");
    assert.equal(remapped.cookies[0].domain, "127.0.0.1");
    assert.equal(remapped.cookies[1].domain, ".example.com");
    assert.equal(remapped.origins[0].origin, "http://127.0.0.1:49999");

    // 2. Same-origin switchApp clears localStorage + seed keys so prior portal token cannot leak
    const deployedAuthFile = path.join(tmp, "deployed.auth.json");
    fs.writeFileSync(
      deployedAuthFile,
      JSON.stringify({
        cookies: [],
        origins: [{ origin: "https://app.example.com", localStorage: [{ name: "roleToken", value: "tok-deployed" }] }],
      }),
      "utf-8"
    );
    let evalCalls = 0;
    let initScriptCalls = 0;
    const sameOriginPage = {
      context: () => ({ clearCookies: async () => {}, addCookies: async () => {}, close: async () => {} }),
      evaluate: async () => {
        evalCalls += 1;
      },
      addInitScript: async () => {
        initScriptCalls += 1;
      },
      waitForTimeout: async () => {},
      goto: async () => {},
      on: () => {},
      mainFrame: () => ({}),
      video: () => null,
    };
    const sameOriginDriver = new VisualVerifyDriver(sameOriginPage as never, {
      outDir: path.join(tmp, "ev"),
      envMeta: {
        envMode: "deployed",
        feUrl: "https://app.example.com/advertiser",
        beUrl: "https://app.example.com",
        expectedApiOrigin: "https://app.example.com",
        apps: {
          advertiser: { id: "advertiser", url: "https://app.example.com/advertiser", origin: "https://app.example.com", storageState: deployedAuthFile },
          admin: { id: "admin", url: "https://app.example.com/admin", origin: "https://app.example.com", storageState: deployedAuthFile },
        },
      },
    });
    await sameOriginDriver.switchApp("admin");
    assert.equal(initScriptCalls, 1);
    const evalsBeforeReturn = evalCalls;
    await sameOriginDriver.switchApp("advertiser");
    assert.ok(evalCalls > evalsBeforeReturn, "Same-origin portal switch must clear localStorage before navigating");
    assert.equal(initScriptCalls, 2, "Same-origin portal switch must re-seed target portal storageState");

    // 3. EnvOrchestrator.prepare() auto-tears down already-started BE when App startup fails (zero leaked PIDs!)
    const bePort = await allocateFreePort("127.0.0.1");
    const fePort = await allocateFreePort("127.0.0.1");
    const okServer = `const http=require('http');http.createServer((_,r)=>{r.writeHead(200);r.end('ok')}).listen(Number(process.env.PORT),'127.0.0.1');`;
    const partialFailOrch = new EnvOrchestrator({
      envMode: "fullstack-local",
      portPolicy: "strict",
      beUrl: `http://127.0.0.1:${bePort}`,
      beCmd: `node -e "${okServer}"`,
      beCwd: tmp,
      feUrl: `http://127.0.0.1:${fePort}`,
      feCmd: `node -e "process.exit(3)"`,
      feCwd: tmp,
    });
    await assert.rejects(() => partialFailOrch.prepare(), /exited early \(code=3/);
    // Even WITHOUT calling partialFailOrch.teardown(), BE port MUST already be released (on POSIX & Windows)!
    assert.deepEqual(inspectPortOwners(bePort), [], "prepare() must auto-teardown BE if FE fails to boot");

    // 4. Console POST /api/jobs/run rejects unknown profileId & POST /api/health-check respects live body.beUrl override
    const liveBe = http.createServer((_, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((r) => liveBe.listen(0, "127.0.0.1", r));
    const liveBePort = (liveBe.address() as AddressInfo).port;
    const deadPort = await allocateFreePort("127.0.0.1");

    const cfgPath = path.join(tmp, "cfg.json");
    saveConfig(
      {
        activeProfileId: "p1",
        profiles: [
          {
            id: "p1",
            name: "Main",
            repo: "",
            envMode: "fullstack-local",
            feUrl: `http://127.0.0.1:${deadPort}`,
            beUrl: `http://127.0.0.1:${deadPort}`,
            feHealthUrl: "",
            beHealthUrl: `http://127.0.0.1:${deadPort}/health`,
            feCmd: "",
            feCwd: "",
            beCmd: "",
            beCwd: "",
            verifyScript: "",
            storageState: "",
            ignoreOrigins: "",
            testCmd: "",
          },
        ],
      },
      cfgPath
    );
    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const badJobRes = await fetch(`${base}/api/jobs/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run-tests", profileId: "nonexistent-ws" }),
      });
      assert.equal(badJobRes.status, 400);

      const hcOverride = (await (
        await fetch(`${base}/api/health-check`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            profileId: "p1",
            feUrl: `http://127.0.0.1:${liveBePort}`,
            beUrl: `http://127.0.0.1:${liveBePort}`,
            beHealthUrl: "",
          }),
        })
      ).json()) as { fe: { ok: boolean; url: string }; be: { ok: boolean; url: string } };
      assert.equal(hcOverride.fe.ok, true);
      assert.equal(hcOverride.be.ok, true);
      assert.equal(hcOverride.be.url, `http://127.0.0.1:${liveBePort}`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => liveBe.close(() => r()));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Regression (v2.6.6): Same-origin switchApp round-trip isolation, Windows CommandLine cwd matcher & install.ps1 shim backup", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v266-regression-"));
  try {
    // 1. Windows CommandLine cwd matching (used when netstat cannot expose cwd on win32)
    assert.equal(
      isWindowsCommandLineMatchingCwd(
        `"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\my-app\\node_modules\\vite\\bin\\vite.js" --port 3000`,
        "C:\\work\\my-app"
      ),
      true,
      "Should match process running script inside expected Windows repo"
    );
    assert.equal(
      isWindowsCommandLineMatchingCwd(
        `node.exe C:/work/my-app/server.js`,
        "C:\\work\\my-app"
      ),
      true,
      "Should match forward-slash normalized Windows paths"
    );
    assert.equal(
      isWindowsCommandLineMatchingCwd(
        `"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\my-app-v2\\node_modules\\vite\\bin\\vite.js"`,
        "C:\\work\\my-app"
      ),
      false,
      "Must reject prefix-similar sibling repository (my-app-v2 vs my-app)"
    );
    assert.equal(
      isWindowsCommandLineMatchingCwd(
        `"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\other\\index.js"`,
        "C:\\"
      ),
      false,
      "Must reject drive root as expected cwd"
    );
    assert.equal(isWindowsCommandLineMatchingCwd(null, "C:\\work\\my-app"), false);
    assert.equal(isWindowsCommandLineMatchingCwd("", "C:\\work\\my-app"), false);

    // 2. Same-origin switchApp round-trip (advertiser -> admin -> advertiser -> admin -> public)
    // Simulates real Playwright behavior where EVERY previously registered addInitScript runs on every page.goto()!
    const advAuth = path.join(tmp, "adv-auth.json");
    const adminAuth = path.join(tmp, "admin-auth.json");
    fs.writeFileSync(
      advAuth,
      JSON.stringify({
        cookies: [{ name: "adv_sid", value: "1", domain: "app.example.com", path: "/" }],
        origins: [
          {
            origin: "https://app.example.com",
            localStorage: [
              { name: "role", value: "advertiser" },
              { name: "adv_only", value: "adv-secret" },
            ],
          },
        ],
      })
    );
    fs.writeFileSync(
      adminAuth,
      JSON.stringify({
        cookies: [{ name: "admin_sid", value: "2", domain: "app.example.com", path: "/" }],
        origins: [
          {
            origin: "https://app.example.com",
            localStorage: [
              { name: "role", value: "admin" },
              { name: "admin_only", value: "admin-secret" },
            ],
          },
        ],
      })
    );

    const lsStore = new Map<string, string>();
    const ssStore = new Map<string, string>();
    const makeStorage = (store: Map<string, string>) => ({
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    });

    const registeredInitScripts: Array<{ fn: (...a: unknown[]) => unknown; arg: unknown }> = [];
    let currentUrl = "about:blank";
    const runWithWindowMock = <T>(fn: (...a: unknown[]) => T, arg?: unknown): T => {
      const prevWindow = (globalThis as Record<string, unknown>).window;
      (globalThis as Record<string, unknown>).window = {
        location: { origin: currentUrl.startsWith("http") ? new URL(currentUrl).origin : "null" },
        localStorage: makeStorage(lsStore),
        sessionStorage: makeStorage(ssStore),
      };
      try {
        return fn(arg);
      } finally {
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
      }
    };

    const mockPage = {
      url: () => currentUrl,
      context: () => ({
        clearCookies: async () => {},
        addCookies: async () => {},
        close: async () => {},
      }),
      addInitScript: async (fn: (...a: unknown[]) => unknown, arg: unknown) => {
        if (typeof fn === "string" || String(fn).includes("__ai_verify")) return;
        registeredInitScripts.push({ fn, arg });
      },
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        if (typeof fn === "string" || String(fn).includes("__ai_verify") || String(fn).includes("__aiVerify")) return;
        return runWithWindowMock(fn, arg);
      },
      waitForTimeout: async () => {},
      goto: async (targetUrl: string) => {
        currentUrl = targetUrl;
        for (const s of registeredInitScripts) {
          runWithWindowMock(s.fn, s.arg);
        }
      },
      on: () => {},
      mainFrame: () => ({}),
      video: () => null,
    };

    const roundTripDriver = new VisualVerifyDriver(mockPage as never, {
      outDir: path.join(tmp, "out"),
      envMeta: {
        envMode: "deployed",
        feUrl: "https://app.example.com/advertiser",
        beUrl: "https://app.example.com",
        expectedApiOrigin: "https://app.example.com",
        apps: {
          advertiser: {
            id: "advertiser",
            url: "https://app.example.com/advertiser",
            origin: "https://app.example.com",
            storageState: advAuth,
          },
          admin: {
            id: "admin",
            url: "https://app.example.com/admin",
            origin: "https://app.example.com",
            storageState: adminAuth,
          },
          public: {
            id: "public",
            url: "https://app.example.com/public",
            origin: "https://app.example.com",
            storageState: "",
          },
        },
      },
    });

    await roundTripDriver.switchApp("advertiser");
    assert.equal(lsStore.get("role"), "advertiser");
    assert.equal(lsStore.get("adv_only"), "adv-secret");
    assert.equal(lsStore.get("admin_only"), undefined);
    assert.equal(registeredInitScripts.length, 1);

    await roundTripDriver.switchApp("admin");
    assert.equal(lsStore.get("role"), "admin");
    assert.equal(lsStore.get("admin_only"), "admin-secret");
    assert.equal(lsStore.get("adv_only"), undefined, "advertiser keys must not leak into admin");
    assert.equal(registeredInitScripts.length, 2);

    // Round-trip back to advertiser -> MUST NOT stack another initScript and MUST NOT leak admin_only!
    await roundTripDriver.switchApp("advertiser");
    assert.equal(lsStore.get("role"), "advertiser");
    assert.equal(lsStore.get("adv_only"), "adv-secret");
    assert.equal(lsStore.get("admin_only"), undefined, "admin initScript must stay inert after switching back to advertiser");
    assert.equal(registeredInitScripts.length, 2, "Must not register duplicate addInitScript on round-trip");

    // Round-trip again to admin -> still clean & zero script accumulation
    await roundTripDriver.switchApp("admin");
    assert.equal(lsStore.get("role"), "admin");
    assert.equal(lsStore.get("admin_only"), "admin-secret");
    assert.equal(lsStore.get("adv_only"), undefined);
    assert.equal(registeredInitScripts.length, 2);

    // Switch to unauthenticated public portal on same origin -> localStorage must be completely empty!
    await roundTripDriver.switchApp("public");
    assert.equal(lsStore.size, 0, "Public same-origin portal must start with clean localStorage (no leaked auth initScripts)");
    assert.equal(registeredInitScripts.length, 2);

    // 3. install.ps1 backs up pre-existing non-managed pr-delivery.cmd shim before overwriting
    const installPs1 = fs.readFileSync(path.join(REPO_ROOT, "install.ps1"), "utf8");
    assert.match(installPs1, /Preserved existing CLI shim at \$CliShim/, "install.ps1 must back up pre-existing CLI shim");
    assert.match(installPs1, /\$CliShim\.bak\.\$ts/, "install.ps1 must use timestamped .bak suffix for shim backup");

    if (process.platform === "win32") {
      const fakeHome = path.join(tmp, "ps-home");
      const binDir = path.join(fakeHome, ".local", "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const existingShim = path.join(binDir, "pr-delivery.cmd");
      fs.writeFileSync(existingShim, "@echo custom-user-shim\r\n");
      execFileSync(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(REPO_ROOT, "install.ps1"), "-Yes", "-Agents", "codex"],
        {
          env: { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome },
          stdio: "pipe",
        }
      );
      const binEntries = fs.readdirSync(binDir);
      assert.ok(
        binEntries.some((f) => f.startsWith("pr-delivery.cmd.bak.")),
        `Expected timestamped backup of pre-existing pr-delivery.cmd in ${binEntries.join(", ")}`
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
