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
