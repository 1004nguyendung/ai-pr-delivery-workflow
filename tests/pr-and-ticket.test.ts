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
