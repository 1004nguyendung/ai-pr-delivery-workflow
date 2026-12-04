/**
 * Unit & property-based tests for visual-verify (OpenSpec parser, SRT builder,
 * Markdown evidence table escaping, and CLI scaffold command).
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
} from "../visual-verify/src/driver.mjs";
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

test("CLI scaffold generates valid JS file from sample OpenSpec", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vv-scaffold-"));
  const outFile = path.join(tmpDir, "verify-sample.mjs");
  try {
    execFileSync("node", [CLI_PATH, "scaffold", SAMPLE_SPEC, "--out", outFile], {
      encoding: "utf-8",
    });
    const code = fs.readFileSync(outFile, "utf-8");
    assert.match(code, /export async function run\(page, driver\)/);
    assert.match(code, /"AC-1"/);
    assert.match(code, /"AC-3"/);
    // Verify generated JS has valid syntax via node --check
    execFileSync("node", ["--check", outFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Property invariant: formatSrtTime always matches HH:MM:SS,mmm and clamps negatives", () => {
  const re = /^\d{2}:\d{2}:\d{2},\d{3}$/;
  const samples = [-500, -1, 0, 1, 999, 1000, 61500, 3661007, 99999999];
  for (const ms of samples) {
    const out = formatSrtTime(ms);
    assert.match(out, re, `Invalid SRT timestamp for ${ms}: ${out}`);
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

test("Property invariant: buildEvidenceTableMarkdown never breaks table columns on hostile captions", () => {
  const md = buildEvidenceTableMarkdown({
    title: "Test PR",
    videoFile: "demo.mp4",
    captures: [
      {
        acId: "AC-1 | special",
        caption: "Line 1\nLine 2 | pipe",
        passed: true,
        relativePath: "AC-1.png",
      },
    ],
  });
  const dataLines = md
    .split("\n")
    .filter((l) => l.startsWith("| AC-1"));
  assert.equal(dataLines.length, 1);
  // Count unescaped inner pipes (4 columns => 5 unescaped pipes total)
  const unescapedPipes = dataLines[0].match(/(?<!\\)\|/g) || [];
  assert.equal(unescapedPipes.length, 5);
});
