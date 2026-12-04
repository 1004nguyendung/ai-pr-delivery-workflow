/**
 * Unit & property-based tests for visual-verify:
 *  - OpenSpec delta-spec parser & script scaffolder
 *  - Real environment topology orchestrator (deployed / fe-local-be-dev / fullstack-local)
 *  - Backend origin integrity guard & query-token sanitization
 *  - SRT timestamp invariants & Markdown evidence table escaping
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildEvidenceTableMarkdown,
  buildSrt,
  formatSrtTime,
  sanitizeNetworkEntry,
} from "../visual-verify/src/driver.mjs";
import {
  auditNetworkOrigin,
  EnvOrchestrator,
  recommendEnvMode,
  validateEnvConfig,
} from "../visual-verify/src/env_orchestrator.mjs";
import {
  parseOpenSpec,
  renderVisualVerifyScript,
} from "../visual-verify/src/openspec_parser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SAMPLE_SPEC = path.join(REPO_ROOT, "visual-verify", "examples", "sample-change.spec.md");
const CLI_PATH = path.join(REPO_ROOT, "visual-verify", "src", "cli.mjs");

test("parseOpenSpec extracts ADDED/MODIFIED scenarios and GIVEN/WHEN/THEN steps", () => {
  const md = fs.readFileSync(SAMPLE_SPEC, "utf-8");
  const scenarios = parseOpenSpec(md);
  assert.equal(scenarios.length, 3);
  assert.equal(scenarios[0].acId, "AC-1");
  assert.equal(scenarios[0].changeType, "ADDED");
  assert.equal(scenarios[0].steps.length, 3);
  assert.equal(scenarios[2].acId, "AC-3");
  assert.equal(scenarios[2].changeType, "MODIFIED");
});

test("renderVisualVerifyScript rejects empty scenario lists", () => {
  assert.throws(() => renderVisualVerifyScript([]), /No OpenSpec/);
});

test("CLI scaffold generates valid JS file accepting (page, driver, env)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vv-scaffold-"));
  const outFile = path.join(tmpDir, "verify-sample.mjs");
  try {
    execFileSync("node", [CLI_PATH, "scaffold", SAMPLE_SPEC, "--out", outFile], {
      encoding: "utf-8",
    });
    const code = fs.readFileSync(outFile, "utf-8");
    assert.match(code, /export async function run\(page, driver, env\)/);
    assert.match(code, /page\.goto\(env\.feUrl/);
    execFileSync("node", ["--check", outFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("recommendEnvMode enforces fullstack-local for parallel FE+BE and fe-local-be-dev when BE is deployed", () => {
  assert.equal(recommendEnvMode({ feChanged: true, beChanged: true, beDeployed: false }), "fullstack-local");
  assert.equal(recommendEnvMode({ feChanged: true, beChanged: true, beDeployed: true }), "fe-local-be-dev");
  assert.equal(recommendEnvMode({ feChanged: true, beChanged: false, beDeployed: false }), "fe-local-be-dev");
  assert.equal(recommendEnvMode({ feChanged: true, beChanged: false, beDeployed: true }), "fe-local-be-dev");
  assert.equal(recommendEnvMode({ feChanged: false, beChanged: false, beDeployed: true }), "deployed");
});

test("validateEnvConfig strictly enforces real target topology rules", () => {
  // Valid modes
  const dep = validateEnvConfig({ envMode: "deployed", feUrl: "https://staging.example.com/app" });
  assert.equal(dep.expectedApiOrigin, "https://staging.example.com");

  const feDev = validateEnvConfig({
    envMode: "fe-local-be-dev",
    feUrl: "http://localhost:5173",
    beUrl: "https://dev-api.example.com",
  });
  assert.equal(feDev.expectedApiOrigin, "https://dev-api.example.com");

  const full = validateEnvConfig({
    envMode: "fullstack-local",
    feUrl: "http://localhost:5173",
    beUrl: "http://127.0.0.1:8080",
  });
  assert.equal(full.expectedApiOrigin, "http://127.0.0.1:8080");

  // Reject remote BE in fullstack-local
  assert.throws(
    () =>
      validateEnvConfig({
        envMode: "fullstack-local",
        feUrl: "http://localhost:5173",
        beUrl: "https://dev-api.example.com",
      }),
    /must verify against local Backend/
  );

  // Reject local BE in fe-local-be-dev
  assert.throws(
    () =>
      validateEnvConfig({
        envMode: "fe-local-be-dev",
        feUrl: "http://localhost:5173",
        beUrl: "http://localhost:8080",
      }),
    /Use --env-mode fullstack-local/
  );

  // Reject file:// protocol
  assert.throws(
    () => validateEnvConfig({ envMode: "deployed", feUrl: "file:///tmp/mock.html" }),
    /Invalid target URL protocol/
  );
});

test("auditNetworkOrigin catches FE accidentally hitting remote Dev BE during fullstack-local test", () => {
  const mixedLog = [
    { method: "GET", origin: "http://127.0.0.1:8080", pathname: "/api/items", isApi: true, status: 200 },
    { method: "POST", origin: "https://dev-api.example.com", pathname: "/api/save", isApi: true, status: 200 },
  ];
  const badAudit = auditNetworkOrigin(mixedLog, {
    envMode: "fullstack-local",
    expectedApiOrigin: "http://127.0.0.1:8080",
    feOrigin: "http://127.0.0.1:5173",
  });
  assert.equal(badAudit.originValid, false);
  assert.equal(badAudit.wrongOriginCalls.length, 1);

  const cleanLog = [
    { method: "POST", origin: "http://127.0.0.1:8080", pathname: "/api/save", isApi: true, status: 200 },
  ];
  const goodAudit = auditNetworkOrigin(cleanLog, {
    envMode: "fullstack-local",
    expectedApiOrigin: "http://127.0.0.1:8080",
    feOrigin: "http://127.0.0.1:5173",
  });
  assert.equal(goodAudit.originValid, true);
  assert.equal(goodAudit.totalApiCalls, 1);
});

test("sanitizeNetworkEntry strips query strings so tokens never leak into network-proof.json", () => {
  const fakeReq = {
    url: () => "https://dev-api.example.com/v1/sites?apiKey=SUPER_SECRET_TOKEN&page=1",
    method: () => "GET",
    resourceType: () => "fetch",
  };
  const fakeRes = { status: () => 200 };
  const entry = sanitizeNetworkEntry(fakeReq, fakeRes);
  assert.equal(entry.pathname, "/v1/sites");
  assert.equal(JSON.stringify(entry).includes("SUPER_SECRET_TOKEN"), false);
});

test("EnvOrchestrator hard-blocks when fullstack-local backend port is down without --be-cmd", async () => {
  const orch = new EnvOrchestrator({
    envMode: "fullstack-local",
    feUrl: "http://127.0.0.1:59991",
    beUrl: "http://127.0.0.1:59992",
  });
  await assert.rejects(() => orch.prepare(), /\[BLOCKED\].*fullstack-local/);
});

test("Property invariant: formatSrtTime always matches HH:MM:SS,mmm and clamps negatives", () => {
  const re = /^\d{2}:\d{2}:\d{2},\d{3}$/;
  const samples = [-500, -1, 0, 1, 999, 1000, 61500, 3661007, 99999999];
  for (const ms of samples) {
    assert.match(formatSrtTime(ms), re);
  }
  assert.equal(formatSrtTime(-100), "00:00:00,000");
  assert.equal(formatSrtTime(3661007), "01:01:01,007");
});

test("Property invariant: buildSrt preserves cue count and non-negative durations", () => {
  const cues = [
    { startMs: 0, endMs: 100, text: "Step 1\nwith newline" },
    { startMs: 100, endMs: 100, text: "Zero-width cue" },
    { startMs: 2500, endMs: 4200, text: "Step 3" },
  ];
  const srt = buildSrt(cues);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:00,400\nStep 1 with newline/m);
  assert.match(srt, /^2\n00:00:00,100 --> 00:00:00,500\nZero-width cue/m);
  assert.match(srt, /^3\n00:00:02,500 --> 00:00:04,200\nStep 3/m);
});

test("Property invariant: buildEvidenceTableMarkdown includes runtime env proof and never breaks columns", () => {
  const md = buildEvidenceTableMarkdown({
    title: "Test PR",
    videoFile: "demo.webm",
    envMeta: {
      envMode: "fullstack-local",
      feUrl: "http://127.0.0.1:5173",
      beUrl: "http://127.0.0.1:8080",
    },
    networkAudit: { totalApiCalls: 3, originValid: true, serverErrors: [] },
    captures: [
      {
        acId: "AC-1 | special",
        caption: "Line 1\nLine 2 | pipe",
        passed: true,
        relativePath: "AC-1.png",
      },
    ],
  });
  assert.match(md, /Runtime Environment Proof/);
  assert.match(md, /fullstack-local/);
  const dataLines = md.split("\n").filter((l) => l.startsWith("| AC-1"));
  assert.equal(dataLines.length, 1);
  const unescapedPipes = dataLines[0].match(/(?<!\\)\|/g) || [];
  assert.equal(unescapedPipes.length, 5);
});
