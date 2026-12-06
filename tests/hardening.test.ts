/**
 * Unified Test Suite (Unit + Property-Based Invariants + Security + Live HTTP/SSE).
 * Strictly typed TypeScript compiled via `yarn build` and run with `node --test dist/tests/all.test.js`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";

import {
  createDefaultConfig,
  saveConfig,
  validateAndNormalizeConfig,
} from "../src/console/config-store.js";
import { JobRunner } from "../src/console/runner.js";
import {
  createConsoleServer,
  isAllowedLocalRequest,
  listEvidenceRuns,
} from "../src/console/server.js";
import {
  allocateFreePort,
  EnvOrchestrator,
  inspectPortOwners,
  validateEnvConfig,
} from "../src/env-orchestrator.js";
import { renderUploadedEvidenceMarkdown } from "../src/evidence-uploader.js";
import { initOpenSpecLocal } from "../src/openspec-bridge.js";
import { isValidBacklogHost } from "../src/ticket-intake.js";
import {
evaluatePrGates,
hasScreenshotEvidence,
isBotComment
} from "../src/pr-intake.js";
import { scanDirectory,scanStagedDiff } from "../src/security-scan.js";
import {
appendUsageLog,
parseUsageLog
} from "../src/usage-log.js";
import {
resolveAppRouteUrl,
VisualVerifyDriver
} from "../src/visual-driver.js";
import { makePr,REPO_ROOT } from "./helpers.js";

test("Hardening: Console cross-port CSRF block, process.execPath runner, bot-comment/badge PR guard, .env templates & honest KPI logs", async () => {
  // 1. Console Origin port guard & Sec-Fetch-Site same-site/cross-site guard
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "http://127.0.0.1:4310", "sec-fetch-site": "same-origin" }, "PUT").ok,
    true
  );
  assert.equal(
    isAllowedLocalRequest({ host: "localhost:4310", origin: "http://localhost:5173" }, "PUT").ok,
    false,
    "Cross-port localhost Origin MUST be rejected"
  );
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "http://localhost:3000" }, "POST").ok,
    false,
    "Cross-port 127.0.0.1 vs localhost Origin MUST be rejected"
  );
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "https://127.0.0.1:4310" }, "POST").ok,
    false,
    "Non-http Origin protocol MUST be rejected"
  );
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "null" }, "POST").ok,
    false,
    "Sandboxed Origin: null MUST be rejected"
  );
  assert.equal(
    isAllowedLocalRequest({ host: "localhost:4310", "sec-fetch-site": "same-site" }, "POST").ok,
    false,
    "same-site (cross-port localhost) mutating request MUST be rejected"
  );
  assert.equal(
    isAllowedLocalRequest({ host: "localhost:4310", "sec-fetch-site": "same-site" }, "GET").ok,
    true,
    "same-site GET navigation should remain allowed"
  );

  // 2. JobRunner uses process.execPath (nvm/fnm/volta safe)
  const runner = new JobRunner({ repoRoot: REPO_ROOT });
  const defCfg = createDefaultConfig();
  const secSpec = runner.buildCommand("security-scan", { targetDir: REPO_ROOT }, defCfg, defCfg.profiles[0]);
  assert.equal(secSpec.cmd, process.execPath);

  // 3. PR Intake ignores bot comments, CI badges & casual 'Acceptance Criteria' questions
  assert.equal(isBotComment({ body: "deployed", author: { __typename: "Bot", login: "vercel" } }), true);
  assert.equal(isBotComment({ body: "summary", author: { __typename: "User", login: "coderabbitai" } }), true);
  assert.equal(
    isBotComment({
      body: "<!-- pr-delivery-evidence:start -->\n![AC-1](https://github.com/user-attachments/assets/111)\n<!-- pr-delivery-evidence:end -->",
      author: { __typename: "Bot", login: "github-actions[bot]" },
    }),
    false,
    "Explicit pr-delivery evidence block must remain honored"
  );
  assert.equal(hasScreenshotEvidence("![CI](https://img.shields.io/badge/CI-passing-green)"), false);
  assert.equal(
    hasScreenshotEvidence("![Build](https://github.com/org/repo/actions/workflows/ci.yml/badge.svg)"),
    false
  );
  assert.equal(hasScreenshotEvidence('<img src="https://avatars.githubusercontent.com/u/1?v=4" />'), false);
  assert.equal(hasScreenshotEvidence("![AC-1](https://github.com/user-attachments/assets/abc-123)"), true);
  assert.equal(hasScreenshotEvidence('<img src="https://user-images.githubusercontent.com/1/shot.png" />'), true);

  const prWithBotsAndBadges = evaluatePrGates({
    ...makePr({
      body: "## Summary\n![CI](https://img.shields.io/badge/CI-green)\nUpdated button color",
      files: ["src/Button.tsx"],
    }),
    comments: {
      nodes: [
        {
          author: { __typename: "Bot", login: "vercel[bot]" },
          body: '<img src="https://vercel.com/preview.png" /> Preview deployed — Acceptance Criteria checked',
        },
        {
          author: { __typename: "User", login: "reviewer2" },
          body: "Where is Acceptance Criteria for this PR?",
        },
      ],
    },
  });
  assert.equal(prWithBotsAndBadges.hasImage, false, "Bot images and CI badges must NOT satisfy FE screenshot gate");
  assert.equal(prWithBotsAndBadges.hasAc, false, "Bot comments and casual questions must NOT satisfy AC gate");
  assert.ok(prWithBotsAndBadges.warnings.some((w) => w.code === "MISSING_FE_SCREENSHOT"));
  assert.ok(prWithBotsAndBadges.warnings.some((w) => w.code === "MISSING_AC"));

  // 4. Security scan exempts .env.example / .env.sample / .env.template / .env.dist while blocking .env / .env.local
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hardening-v267-"));
  try {
    execFileSync("git", ["-C", tmp, "init", "-q"]);
    for (const tpl of [".env.example", ".env.sample", ".env.template", ".env.dist"]) {
      fs.writeFileSync(path.join(tmp, tpl), "API_URL=http://localhost:8080\n");
    }
    execFileSync("git", ["-C", tmp, "add", ".env.example", ".env.sample", ".env.template", ".env.dist"]);
    assert.equal(scanStagedDiff(tmp).passed, true);
    assert.equal(scanDirectory(tmp).passed, true);

    fs.writeFileSync(path.join(tmp, ".env.local"), "SECRET_VAL=hello\n");
    execFileSync("git", ["-C", tmp, "add", "-f", ".env.local"]);
    assert.equal(scanStagedDiff(tmp).forbiddenFiles.includes(".env.local"), true);

    // 5. Honest KPI usage logging: omitted stepsAuto records N/A instead of hardcoded 9/10
    const logFile = path.join(tmp, "usage.md");
    await appendUsageLog(
      { task: "AUTO-1", type: "FULLSTACK", mode: "security-scan", baselineMin: 0, durationMin: 0.5, stepsAuto: null, status: "FAIL", note: "auto" },
      logFile
    );
    await appendUsageLog(
      { task: "TASK-2", type: "FE", mode: "full", baselineMin: 30, durationMin: 10, stepsAuto: 8, status: "PASS", note: "manual" },
      logFile
    );
    const parsed = parseUsageLog(fs.readFileSync(logFile, "utf-8"));
    assert.equal(parsed.rows[0].autoSteps, "N/A");
    assert.equal(parsed.rows[1].autoSteps, "8/10");
    assert.equal(parsed.summary.avgAutomationPct, 80, "N/A rows must NOT distort avgAutomationPct");
    assert.equal(parsed.summary.avgBaselineMin, 30, "Zero-baseline auto rows must NOT distort avgBaselineMin");
    assert.equal(parsed.summary.totalTimeSavedMin, 20, "Zero-baseline auto rows must NOT subtract from totalTimeSavedMin");

    // 6. Live Console server blocks cross-port localhost PUT /api/config & records N/A when stepsAuto omitted
    const cfgPath = path.join(tmp, "config.json");
    saveConfig({ usageLogFile: path.join(tmp, "console-usage.md") }, cfgPath);
    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const blockedRes = await fetch(`${base}/api/config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" },
        body: JSON.stringify({}),
      });
      assert.equal(blockedRes.status, 403);

      const postLogRes = await fetch(`${base}/api/logs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: "PROJ-999", type: "BE", durationMin: 5, status: "PASS" }),
      });
      assert.equal(postLogRes.status, 201);
      const logsJson = (await (await fetch(`${base}/api/logs`)).json()) as {
        rows: Array<{ autoSteps: string }>;
        summary: { avgAutomationPct: number };
      };
      assert.equal(logsJson.rows[0].autoSteps, "N/A");
      assert.equal(logsJson.summary.avgAutomationPct, 0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hardening Pass 2: _spawn cwd guard, persistent isolated auth-save, switchApp routePath/about:blank/direct-goto, evidence filter, backlog skipped & monorepo openspec exclude", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hardening-p2-"));
  try {
    // 1. EnvOrchestrator._spawn fails cleanly on non-existent cwd without crashing or leaking BE
    const bePort = await allocateFreePort("127.0.0.1");
    const fePort = await allocateFreePort("127.0.0.1");
    const beScript = path.join(tmp, "be.cjs");
    fs.writeFileSync(
      beScript,
      `require("http").createServer((_, res) => { res.writeHead(200); res.end("ok"); }).listen(${bePort}, "127.0.0.1");`,
      "utf-8"
    );
    const badCwdOrch = new EnvOrchestrator({
      envMode: "fullstack-local",
      beUrl: `http://127.0.0.1:${bePort}`,
      beCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(beScript)}`,
      beCwd: tmp,
      feUrl: `http://127.0.0.1:${fePort}`,
      feCmd: "echo should-not-run",
      feCwd: path.join(tmp, "does-not-exist-dir"),
    });
    await assert.rejects(
      () => badCwdOrch.prepare(),
      /Working directory for Local Frontend does not exist/
    );
    assert.deepEqual(inspectPortOwners(bePort), [], "BE process MUST be torn down cleanly when FE cwd fails");

    // 2. JobRunner auth-save saves to os.homedir() (never /tmp evidenceRoot) and never overwrites legacy profile.storageState in multi-app
    const runner = new JobRunner({ repoRoot: REPO_ROOT });
    const cfg = createDefaultConfig();
    cfg.evidenceRoot = path.join(tmp, "volatile-tmp-evidence");
    cfg.profiles[0].storageState = path.join(tmp, "legacy-single-fe.auth.json");
    cfg.profiles[0].apps = [
      { id: "advertiser", name: "Advertiser", url: "http://localhost:5173", healthUrl: "", cmd: "", cwd: "", storageState: path.join(tmp, "adv.auth.json"), testCmd: "", repo: "" },
      { id: "publisher", name: "Publisher", url: "http://localhost:5174", healthUrl: "", cmd: "", cwd: "", storageState: "", testCmd: "", repo: "" },
    ];
    const pubAuthSpec = runner.buildCommand("auth-save", { appId: "publisher" }, cfg, cfg.profiles[0]);
    const outIdx = pubAuthSpec.args.indexOf("--out");
    assert.ok(outIdx !== -1);
    const pubOutPath = pubAuthSpec.args[outIdx + 1];
    assert.equal(pubOutPath.startsWith(cfg.evidenceRoot), false, "Portal auth must NOT be stored inside volatile evidenceRoot");
    assert.notEqual(pubOutPath, cfg.profiles[0].storageState, "Multi-app portal must NOT fall back to legacy profile.storageState");
    assert.ok(pubOutPath.startsWith(os.homedir()), "Default portal auth should persist in os.homedir()");

    // 3. resolveAppRouteUrl preserves path-routed base paths without double-prefixing
    assert.equal(resolveAppRouteUrl("http://localhost:5173", "/campaigns"), "http://localhost:5173/campaigns");
    assert.equal(resolveAppRouteUrl("https://portal.example.com/advertiser", "/campaigns"), "https://portal.example.com/advertiser/campaigns");
    assert.equal(resolveAppRouteUrl("https://portal.example.com/advertiser/", "campaigns?tab=1"), "https://portal.example.com/advertiser/campaigns?tab=1");
    assert.equal(resolveAppRouteUrl("https://portal.example.com/advertiser", "/advertiser/campaigns"), "https://portal.example.com/advertiser/campaigns");

    // 4. switchApp handles: (a) starting from about:blank on shared origin, (b) returning from otherOrigin to shared origin
    const advAuth = path.join(tmp, "adv.auth.json");
    const adminAuth = path.join(tmp, "admin.auth.json");
    fs.writeFileSync(
      advAuth,
      JSON.stringify({ cookies: [], origins: [{ origin: "https://portal.example.com", localStorage: [{ name: "role", value: "adv" }, { name: "adv_key", value: "1" }] }] })
    );
    fs.writeFileSync(
      adminAuth,
      JSON.stringify({ cookies: [], origins: [{ origin: "https://portal.example.com", localStorage: [{ name: "role", value: "admin" }, { name: "admin_key", value: "2" }] }] })
    );

    const lsByOrigin = new Map<string, Map<string, string>>([
      ["https://portal.example.com", new Map([["role", "adv"], ["adv_key", "1"]])],
    ]);
    const ssByOrigin = new Map<string, Map<string, string>>();
    const getStore = (map: Map<string, Map<string, string>>, origin: string): Map<string, string> => {
      if (!map.has(origin)) map.set(origin, new Map());
      return map.get(origin)!;
    };
    const initScripts: Array<{ fn: (...a: unknown[]) => void; arg: unknown }> = [];
    let currentUrl = "about:blank";
    const mockWin = (origin: string) => {
      const ls = getStore(lsByOrigin, origin);
      const ss = getStore(ssByOrigin, origin);
      return {
        __AI_VERIFY_OVERLAY_INSTALLED__: true,
        __aiVerify: { moveCursor: () => {}, setSubtitle: () => {}, clickRipple: () => {}, setHighlight: () => {} },
        location: { origin },
        localStorage: {
          clear: () => ls.clear(),
          setItem: (k: string, v: string) => ls.set(k, String(v)),
          getItem: (k: string) => ls.get(k) ?? null,
        },
        sessionStorage: {
          get length() { return ss.size; },
          key: (i: number) => [...ss.keys()][i] ?? null,
          getItem: (k: string) => ss.get(k) ?? null,
          setItem: (k: string, v: string) => ss.set(k, String(v)),
          removeItem: (k: string) => ss.delete(k),
        },
      };
    };
    const runWithWin = (origin: string, fn: (...a: unknown[]) => unknown, arg?: unknown): unknown => {
      if (origin === "about:blank") throw new Error("SecurityError: about:blank storage");
      const prevWin = (globalThis as Record<string, unknown>).window;
      (globalThis as Record<string, unknown>).window = mockWin(origin);
      try {
        return fn(arg);
      } finally {
        if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWin;
      }
    };
    const responseHandlers: Array<(res: unknown) => void> = [];
    const mainFrame = {};
    const mockPage = {
      context: () => ({ clearCookies: async () => {}, addCookies: async () => {} }),
      addInitScript: async (fn: (...a: unknown[]) => void, arg?: unknown) => {
        if (arg !== undefined) initScripts.push({ fn, arg });
      },
      on: (evt: string, fn: (res: unknown) => void) => {
        if (evt === "response") responseHandlers.push(fn);
      },
      mainFrame: () => mainFrame,
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        const origin = currentUrl === "about:blank" ? "about:blank" : new URL(currentUrl).origin;
        return runWithWin(origin, fn, arg);
      },
      goto: async (url: string) => {
        currentUrl = url;
        const origin = new URL(url).origin;
        for (const h of responseHandlers) {
          h({
            status: () => 200,
            request: () => ({
              url: () => url,
              method: () => "GET",
              resourceType: () => "document",
              isNavigationRequest: () => true,
              frame: () => mainFrame,
            }),
          });
        }
        for (const s of initScripts) runWithWin(origin, s.fn, s.arg);
      },
      waitForTimeout: async () => {},
    } as unknown as Page;

    const driver = new VisualVerifyDriver(mockPage, {
      outDir: path.join(tmp, "ev"),
      envMeta: {
        envMode: "deployed",
        feUrl: "https://portal.example.com/advertiser",
        beUrl: "https://api.example.com",
        expectedApiOrigin: "https://api.example.com",
        apps: {
          advertiser: { id: "advertiser", url: "https://portal.example.com/advertiser", origin: "https://portal.example.com", storageState: advAuth },
          admin: { id: "admin", url: "https://portal.example.com/admin", origin: "https://portal.example.com", storageState: adminAuth },
          other: { id: "other", url: "https://other.example.com", origin: "https://other.example.com" },
        },
      },
    });
    await driver.init();

    // (a) Starting from about:blank -> switchApp("admin") must clear preloaded advertiser localStorage!
    await driver.switchApp("admin", { routePath: "/users" });
    assert.equal(currentUrl, "https://portal.example.com/admin/users");
    const sharedLs = getStore(lsByOrigin, "https://portal.example.com");
    assert.equal(sharedLs.get("role"), "admin");
    assert.equal(sharedLs.get("adv_key"), undefined, "Preloaded advertiser key must NOT leak when switching from about:blank");

    // (b) Leaving shared origin to otherOrigin -> returning to shared origin as admin must re-seed admin!
    await driver.switchApp("other");
    await driver.switchApp("admin");
    assert.equal(sharedLs.get("role"), "admin", "Returning from other origin to shared origin must seed admin localStorage");
    assert.equal(sharedLs.get("admin_key"), "2");

    // 5. listEvidenceRuns ignores .ticket-attachments and legacy ticket-*-attachments dirs
    const evRoot = path.join(tmp, "evidence-root");
    fs.mkdirSync(path.join(evRoot, ".ticket-attachments", "PROJ-1"), { recursive: true });
    fs.writeFileSync(path.join(evRoot, ".ticket-attachments", "PROJ-1", "mockup.png"), "x");
    fs.mkdirSync(path.join(evRoot, "ticket-PROJ-1-attachments"), { recursive: true });
    fs.writeFileSync(path.join(evRoot, "ticket-PROJ-1-attachments", "mockup.png"), "x");
    fs.mkdirSync(path.join(evRoot, "real-run-1"), { recursive: true });
    fs.writeFileSync(path.join(evRoot, "real-run-1", "AC-1.png"), "x");
    const listed = listEvidenceRuns(evRoot);
    assert.deepEqual(listed.map((r) => r.runId), ["real-run-1"]);

    // 6. Backlog markdown marks skipped files as *(skipped)* instead of falsely claiming Attached
    const backlogMd = renderUploadedEvidenceMarkdown({
      evidence: {
        runDir: path.join(evRoot, "real-run-1"),
        screenshots: ["AC-1.png", "AC-2.png"],
        videoFile: "demo.mp4",
        meta: {
          title: "Skip Test",
          captures: [
            { acId: "AC-1", caption: "Uploaded", passed: true, relativePath: "AC-1.png" },
            { acId: "AC-2", caption: "Too big", passed: true, relativePath: "AC-2.png" },
          ],
        },
        networkProof: null,
        evidenceTableMd: "",
      },
      target: "backlog",
      skippedFiles: new Set(["AC-2.png", "demo.mp4"]),
    });
    assert.match(backlogMd, /Attached: `AC-1\.png`/);
    assert.match(backlogMd, /`AC-2\.png` \*\(skipped\)\*/);
    assert.match(backlogMd, /`demo\.mp4` \*\(skipped\)\*/);

    // 7. Monorepo openspec init-local anchors exclude rule to subfolder (/apps/advertiser/openspec/)
    const monoRoot = path.join(tmp, "monorepo");
    const subApp = path.join(monoRoot, "apps", "advertiser");
    fs.mkdirSync(subApp, { recursive: true });
    execFileSync("git", ["-C", monoRoot, "init", "-q"]);
    const initRes = initOpenSpecLocal(subApp);
    assert.ok(initRes.excludePath);
    const excludeContent = fs.readFileSync(initRes.excludePath!, "utf-8");
    assert.ok(
      excludeContent.includes("/apps/advertiser/openspec/"),
      `Expected anchored monorepo exclude rule, got:\n${excludeContent}`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hardening Pass 3: run-tests blocks unknown external repo, strict Backlog host & webhook URL validation, single-app storageState & idempotent Stop", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hardening-p3-"));
  try {
    // 1. External repo without detectable test runner MUST throw [BLOCKED] instead of running workflow self-tests
    const emptyExternalRepo = path.join(tmp, "external-repo-no-tests");
    fs.mkdirSync(emptyExternalRepo, { recursive: true });
    const runner = new JobRunner({ repoRoot: REPO_ROOT });
    const cfg = createDefaultConfig();
    cfg.profiles[0].feCwd = emptyExternalRepo;
    assert.throws(
      () => runner.buildCommand("run-tests", { repoLayer: "fe" }, cfg, cfg.profiles[0]),
      /Could not auto-detect a test command/
    );

    // 2. Strict Backlog host validation rejects malformed subdomains
    assert.equal(isValidBacklogHost("my-team.backlog.com"), true);
    assert.equal(isValidBacklogHost("acme123.backlog.jp"), true);
    assert.equal(isValidBacklogHost("corp.backlogtool.com"), true);
    for (const bad of ["..backlog.com", "my team.backlog.com", "a.b.backlog.com", "backlog.com", "-bad.backlog.com"]) {
      assert.equal(isValidBacklogHost(bad), false, `Expected invalid Backlog host '${bad}' to be rejected`);
    }

    // 3. webhookUrl validation rejects non-URL / non-HTTP(S) strings
    assert.throws(() => validateAndNormalizeConfig({ webhookUrl: "not-a-valid-url" }), /Invalid Slack webhook URL/);
    assert.throws(() => validateAndNormalizeConfig({ webhookUrl: "ftp://hooks.slack.com/services/a/b/c" }), /Invalid Slack webhook URL protocol/);
    assert.equal(
      validateAndNormalizeConfig({ webhookUrl: "https://hooks.slack.com/services/T1/B2/C3" }).webhookUrl,
      "https://hooks.slack.com/services/T1/B2/C3"
    );

    // 4. validateEnvConfig preserves storageState for single-app default portal
    const validatedSingle = validateEnvConfig({
      envMode: "deployed",
      feUrl: "https://portal.example.com",
      storageState: "/tmp/custom.auth.json",
    });
    assert.equal(validatedSingle.apps?.default?.storageState, "/tmp/custom.auth.json");

    // 5. Double-clicking Stop on a running job is idempotent (only 1 SIGTERM log emitted)
    cfg.profiles[0].feTestCmd = `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)"`;
    const started = runner.startJob("run-tests", { repoLayer: "fe" }, cfg, cfg.profiles[0]);
    runner.stopJob(started.id, 1500);
    const secondStop = runner.stopJob(started.id, 1500);
    const sigtermLogs = (secondStop?.logs || []).filter((l) => l.line.includes("[STOP] Sent SIGTERM"));
    assert.equal(sigtermLogs.length, 1, "Double Stop must NOT send duplicate SIGTERM signals");
    await runner.stopAllRunningJobsAsync(1500);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
