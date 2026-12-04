/**
 * Unit, security & live HTTP/SSE integration tests for Local Control Console (dashboard/).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  loadConfig,
  saveConfig,
  validateAndNormalizeConfig,
} from "../dashboard/config_store.mjs";
import {
  createDashboardServer,
  isAllowedLocalRequest,
  parseUsageLogMarkdown,
  resolveSafeEvidenceFile,
} from "../dashboard/server.mjs";

test("config_store persists local config with 0600 permissions and normalizes invalid fields", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-cfg-"));
  const cfgPath = path.join(tmpDir, "config.json");
  try {
    const initial = loadConfig(cfgPath);
    assert.equal(initial.profiles.length, 1);
    const mode = fs.statSync(cfgPath).mode & 0o777;
    assert.equal(mode, 0o600);

    const updated = saveConfig(
      {
        activeProfileId: "dup",
        profiles: [
          { id: "dup", name: "App A", envMode: "INVALID_MODE", feUrl: "http://localhost:5173" },
          { id: "dup", name: "App B", envMode: "fullstack-local", feUrl: "http://localhost:3000" },
        ],
      },
      cfgPath
    );
    assert.equal(updated.profiles.length, 2);
    assert.equal(updated.profiles[0].envMode, "fe-local-be-dev");
    assert.notEqual(updated.profiles[0].id, updated.profiles[1].id);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Security invariant: resolveSafeEvidenceFile blocks path traversal attempts", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-ev-"));
  const runDir = path.join(tmpDir, "run-1");
  fs.mkdirSync(runDir, { recursive: true });
  const okFile = path.join(runDir, "AC-1.png");
  fs.writeFileSync(okFile, "fake-png");
  try {
    assert.equal(resolveSafeEvidenceFile(tmpDir, "run-1", "AC-1.png"), okFile);
    assert.equal(resolveSafeEvidenceFile(tmpDir, "../etc", "passwd"), null);
    assert.equal(resolveSafeEvidenceFile(tmpDir, "run-1", "../../etc/passwd"), null);
    assert.equal(resolveSafeEvidenceFile(tmpDir, "run-1", "sub/file.png"), null);
    assert.equal(resolveSafeEvidenceFile(tmpDir, "run-1", "missing.png"), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseUsageLogMarkdown parses escaped pipes and computes summary accurately", () => {
  const md = [
    "# Log",
    "| Timestamp | Task / PR Ref | Type | Mode | Baseline (min) | Actual (min) | Auto Steps | Status | Notes |",
    "| :--- | :--- | :-: | :--- | :-: | :-: | :-: | :-: | :--- |",
    "| 2026-12-05 00:00 | PR-1 | FE | full | 30 | 10 | 9/10 | PASS | Fixed A \\| B |",
    "| 2026-12-05 00:10 | PR-2 | BE | audit-only | 20 | 10 | 8/10 | FAIL | Lint fail |",
  ].join("\n");
  const parsed = parseUsageLogMarkdown(md);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[1].notes, "Fixed A | B");
  assert.equal(parsed.summary.totalRuns, 2);
  assert.equal(parsed.summary.passRatePct, 50);
  assert.equal(parsed.summary.totalTimeSavedMin, 30);
  assert.equal(parsed.summary.avgAutomationPct, 85);
});

test("Live HTTP + SSE integration: hot-reload config, run security-scan job, and stream SSE logs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-srv-"));
  const cfgPath = path.join(tmpDir, "config.json");
  const { server } = createDashboardServer({ configPath: cfgPath });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. UI HTML loads
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /AI PR Delivery Console/);

    // 2. Hot-reload PUT /api/config
    const cfgGet = await (await fetch(`${base}/api/config`)).json();
    cfgGet.config.profiles[0].name = "Updated Realtime Profile";
    cfgGet.config.profiles[0].envMode = "fullstack-local";
    cfgGet.config.profiles[0].beUrl = "http://127.0.0.1:8080";
    const putRes = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfgGet.config),
    });
    assert.equal(putRes.status, 200);
    const reloaded = await (await fetch(`${base}/api/config`)).json();
    assert.equal(reloaded.config.profiles[0].name, "Updated Realtime Profile");
    assert.equal(reloaded.config.profiles[0].envMode, "fullstack-local");

    // 3. Path traversal & cross-site CSRF blocked over HTTP
    const travRes = await fetch(`${base}/api/evidence-file?run=../../etc&file=passwd`);
    assert.equal(travRes.status, 404);

    const csrfRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ action: "security-scan" }),
    });
    assert.equal(csrfRes.status, 403);

    // 4. Start security-scan job & consume live SSE stream until completion
    const runRes = await fetch(`${base}/api/jobs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "security-scan", params: { targetDir: tmpDir } }),
    });
    assert.equal(runRes.status, 201);
    const { job } = await runRes.json();

    const sseRes = await fetch(`${base}/api/jobs/${job.id}/stream`);
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.match(sseText, /event: snapshot/);
    assert.match(sseText, /\[PASS\]/);
    assert.match(sseText, /event: done/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Security invariant: isAllowedLocalRequest blocks DNS rebinding and cross-site CSRF", () => {
  assert.equal(isAllowedLocalRequest({ host: "127.0.0.1:4310" }, "GET").ok, true);
  assert.equal(
    isAllowedLocalRequest(
      { host: "localhost:4310", origin: "http://localhost:4310", "sec-fetch-site": "same-origin" },
      "POST"
    ).ok,
    true
  );
  assert.equal(isAllowedLocalRequest({ host: "evil.example:4310" }, "GET").ok, false);
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", origin: "https://evil.example" }, "POST").ok,
    false
  );
  assert.equal(
    isAllowedLocalRequest({ host: "127.0.0.1:4310", "sec-fetch-site": "cross-site" }, "POST").ok,
    false
  );
});

test("validateAndNormalizeConfig falls back safely on empty/corrupted payload", () => {
  const norm = validateAndNormalizeConfig({});
  assert.equal(norm.profiles.length, 1);
  assert.equal(norm.activeProfileId, norm.profiles[0].id);
});
