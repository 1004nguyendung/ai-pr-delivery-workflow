/**
 * Unified Test Suite (Unit + Property-Based Invariants + Security + Live HTTP/SSE).
 * Strictly typed TypeScript compiled via `yarn build` and run with `node --test dist/tests/all.test.js`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
loadConfig,
redactConfigForClient,
resolveProfileApp,
resolveProfileApps,
resolveProfileProjectDir,
saveConfig,
validateAndNormalizeConfig
} from "../src/console/config-store.js";
import { detectProjectTestCommand,JobRunner } from "../src/console/runner.js";
import {
closeServerGracefully,
createConsoleServer,
isAllowedLocalRequest,
listEvidenceRuns,
resolveSafeEvidenceFile,
} from "../src/console/server.js";
import { inspectSetupStatus } from "../src/console/setup-status.js";
import { detectWorkspaceFromPath, parseGitRemoteSlug } from "../src/console/workspace-detector.js";
import {
auditNetworkOrigin
} from "../src/env-orchestrator.js";
import { scanDirectory } from "../src/security-scan.js";
import {
downloadBacklogAttachments,
formatTicketMarkdown
} from "../src/ticket-intake.js";
import { CLI,REPO_ROOT } from "./helpers.js";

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

test("Feature (v2.6.0): Redesigned Console UI contains zero 'AI' branding and wires multi-app & port-policy controls", () => {
  const pubDir = path.join(REPO_ROOT, "src", "console", "public");
  const uiFiles = [
    "index.html",
    "app.js",
    "styles.css",
    ...fs.readdirSync(path.join(pubDir, "js")).map((f) => path.join("js", f)),
  ];
  for (const file of uiFiles) {
    const content = fs.readFileSync(path.join(pubDir, file), "utf-8");
    assert.equal(/\bAI\b/.test(content), false, `Found forbidden 'AI' wording in Console UI file: ${file}`);
  }
  const html = fs.readFileSync(path.join(pubDir, "index.html"), "utf-8");
  for (const id of [
    "onboarding-card",
    "onboarding-steps",
    "onb-cmd-type",
    "onb-cmd-preview",
    "verify-apps-chips",
    "run-port-policy",
    "apps-registry-list",
    "evidence-compare-select",
    "unsaved-bar",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Expected redesigned Console UI element #${id}`);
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

test("Feature (v2.7.3): Console GET /api/setup-status accurately reports real local setup readiness", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v273-setup-"));
  const fakeHome = path.join(tmp, "home");
  const appDir = path.join(tmp, "app-fe");
  const evRoot = path.join(tmp, "evidence");
  const cfgPath = path.join(tmp, "config.json");
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(evRoot, { recursive: true });

  const prevHome = process.env.PR_DELIVERY_HOME;
  const prevBkKey = process.env.BACKLOG_API_KEY;
  const prevGhAuth = process.env.PR_DELIVERY_GITHUB_AUTH;
  try {
    process.env.PR_DELIVERY_HOME = fakeHome;
    delete process.env.BACKLOG_API_KEY;
    delete process.env.PR_DELIVERY_GITHUB_AUTH;

    // 1. Fresh empty machine -> 0/4 core steps complete
    const emptyCfg = saveConfig({ evidenceRoot: evRoot }, cfgPath);
    const emptyStatus = inspectSetupStatus(emptyCfg, REPO_ROOT, { homeDir: fakeHome });
    assert.equal(emptyStatus.install.ready, false);
    assert.equal(emptyStatus.workspace.ready, false);
    assert.equal(emptyStatus.backlog.ready, false);
    assert.equal(emptyStatus.verified.ready, false);
    assert.equal(emptyStatus.completedCoreSteps, 0);
    assert.equal(emptyStatus.allCoreReady, false);

    // 2. Populate skill + rule + CLI + workspace + Backlog + auth + 1 evidence run -> 4/4 ready!
    fs.mkdirSync(path.join(fakeHome, ".gemini", "config", "skills", "pr-delivery"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".gemini", "config", "skills", "pr-delivery", "SKILL.md"), "# ok\n");
    fs.mkdirSync(path.join(fakeHome, ".gemini", "config", "rules"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".gemini", "config", "rules", "pr-delivery-triggers.md"), "# ok\n");
    fs.mkdirSync(path.join(fakeHome, ".local", "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".local", "bin", process.platform === "win32" ? "pr-delivery.cmd" : "pr-delivery"),
      "#!/bin/sh\n"
    );
    const appAuth = path.join(tmp, "app.auth.json");
    const ghAuth = path.join(tmp, "gh.auth.json");
    fs.writeFileSync(appAuth, '{"cookies":[],"origins":[]}\n');
    fs.writeFileSync(ghAuth, '{"cookies":[],"origins":[]}\n');
    fs.mkdirSync(path.join(evRoot, "demo-run-1"), { recursive: true });

    saveConfig(
      {
        evidenceRoot: evRoot,
        activeProfileId: "ws1",
        integrations: {
          backlogSpaceHost: "demo.backlog.com",
          backlogApiKey: "synthetic_setup_key_273",
          githubAuthState: ghAuth,
        },
        profiles: [
          {
            id: "ws1",
            name: "Ready Workspace",
            repo: "org/app",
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
            verifyScript: "",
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
                cwd: appDir,
                storageState: appAuth,
                testCmd: "",
                repo: "org/advertiser",
              },
            ],
          },
        ],
      },
      cfgPath
    );

    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/api/setup-status`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as ReturnType<typeof inspectSetupStatus>;
      assert.equal(data.install.ready, true);
      assert.equal(data.workspace.ready, true);
      assert.equal(data.backlog.ready, true);
      assert.equal(data.auth.appAuthReady, true);
      assert.equal(data.auth.githubAuthReady, true);
      assert.equal(data.verified.ready, true);
      assert.equal(data.completedCoreSteps, 4);
      assert.equal(data.allCoreReady, true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    if (prevHome === undefined) delete process.env.PR_DELIVERY_HOME;
    else process.env.PR_DELIVERY_HOME = prevHome;
    if (prevBkKey === undefined) delete process.env.BACKLOG_API_KEY;
    else process.env.BACKLOG_API_KEY = prevBkKey;
    if (prevGhAuth === undefined) delete process.env.PR_DELIVERY_GITHUB_AUTH;
    else process.env.PR_DELIVERY_GITHUB_AUTH = prevGhAuth;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Feature (v2.8.0): Workspace Auto-Detector scans monorepo/single apps, SSH host alias & safe API URL + VI/EN language config", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "detect-ws-"));
  const cfgPath = path.join(tmp, "config.json");
  try {
    // 1. Parse SSH host alias + HTTPS git remotes accurately
    assert.equal(parseGitRemoteSlug("git@github.com-itify-pul:AdPulHQ/adpul-frontend.git"), "AdPulHQ/adpul-frontend");
    assert.equal(parseGitRemoteSlug("https://github.com/org/platform-web.git"), "org/platform-web");

    // 2. Synthetic Turborepo monorepo (3 Vite portals + 1 non-FE shared pkg + .env.local with public API URL + secret)
    const mono = path.join(tmp, "adpul-frontend");
    const advDir = path.join(mono, "apps", "advertiser");
    const pubDir = path.join(mono, "apps", "publisher");
    const admDir = path.join(mono, "apps", "admin");
    const sharedDir = path.join(mono, "packages", "shared");
    for (const d of [advDir, pubDir, admDir, sharedDir]) fs.mkdirSync(d, { recursive: true });
    execFileSync("git", ["-C", mono, "init", "-q"]);
    execFileSync("git", ["-C", mono, "remote", "add", "origin", "git@github.com-itify-pul:AdPulHQ/adpul-frontend.git"]);
    fs.writeFileSync(path.join(mono, "yarn.lock"), "# yarn lock\n");
    fs.writeFileSync(
      path.join(mono, ".env.local"),
      "VITE_API_BASE_URL=https://dev-api.adpul.example\nSECRET_TOKEN=never_touch_this\n"
    );

    const writeViteApp = (dir: string, name: string, port: number) => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name, scripts: { dev: "vite", test: "vitest run" }, devDependencies: { vite: "6.0.0" } })
      );
      fs.writeFileSync(path.join(dir, "vite.config.ts"), `export default { server: { port: ${port} } };\n`);
    };
    writeViteApp(advDir, "advertiser", 5174);
    writeViteApp(pubDir, "publisher", 5173);
    writeViteApp(admDir, "admin", 5175);
    fs.writeFileSync(path.join(sharedDir, "package.json"), JSON.stringify({ name: "shared", scripts: { dev: "tsup --watch" } }));

    const detected = detectWorkspaceFromPath(mono);
    assert.equal(detected.isMonorepo, true);
    assert.equal(detected.repo, "AdPulHQ/adpul-frontend");
    assert.equal(detected.packageManager, "yarn");
    assert.equal(detected.beUrl, "https://dev-api.adpul.example");
    assert.equal(detected.envMode, "fe-local-be-dev");
    assert.equal(detected.apps.length, 3);
    assert.deepEqual(
      detected.apps.map((a) => [a.id, a.url, a.cmd, a.testCmd]),
      [
        ["admin", "http://localhost:5175", "yarn dev --port $PORT --strictPort", "yarn test"],
        ["advertiser", "http://localhost:5174", "yarn dev --port $PORT --strictPort", "yarn test"],
        ["publisher", "http://localhost:5173", "yarn dev --port $PORT --strictPort", "yarn test"],
      ]
    );

    // 3. Live Console API: POST /api/detect-workspace + language persistence in PUT /api/config
    const { server } = createConsoleServer({ configPath: cfgPath });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const detRes = await fetch(`${base}/api/detect-workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: mono }),
      });
      assert.equal(detRes.status, 200);
      const detJson = (await detRes.json()) as { detected: ReturnType<typeof detectWorkspaceFromPath> };
      assert.equal(detJson.detected.apps.length, 3);
      assert.equal(detJson.detected.repo, "AdPulHQ/adpul-frontend");

      const badRes = await fetch(`${base}/api/detect-workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path.join(tmp, "missing-folder") }),
      });
      assert.equal(badRes.status, 400);

      const putRes = await fetch(`${base}/api/language`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: "vi" }),
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as { language?: string };
      assert.equal(putJson.language, "vi");
      const cfgRes = await fetch(`${base}/api/config`);
      const cfgJson = (await cfgRes.json()) as { config: { language?: string } };
      assert.equal(cfgJson.config.language, "vi");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
