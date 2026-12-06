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
  createDefaultConfig,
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
  hasScreenshotEvidence,
  isBotComment,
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
  resolveAppRouteUrl,
  sanitizeNetworkEntry,
  VisualVerifyDriver,
} from "../src/visual-driver.js";
import { CLI, INSTALL_PS1, INSTALL_SH, makePr, REPO_ROOT, SAMPLE_SPEC } from "./helpers.js";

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
