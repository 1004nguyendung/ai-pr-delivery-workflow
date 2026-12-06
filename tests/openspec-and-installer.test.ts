/**
 * Unified Test Suite (Unit + Property-Based Invariants + Security + Live HTTP/SSE).
 * Strictly typed TypeScript compiled via `yarn build` and run with `node --test dist/tests/all.test.js`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  archiveOpenSpecChange,
  initOpenSpecLocal,
  listOpenSpecChanges,
  resolveOpenSpecRoot,
  scaffoldFromOpenSpecChange,
  validateOpenSpec,
} from "../src/openspec-bridge.js";
import { detectProjectTestCommand } from "../src/console/runner.js";
import { parseOpenSpec } from "../src/openspec-parser.js";
import { CLI,INSTALL_PS1,INSTALL_SH,REPO_ROOT } from "./helpers.js";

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

test("Unified CLI --help works cleanly", () => {
  const help = execFileSync("node", [CLI, "--help"], { encoding: "utf-8" });
  assert.match(help, /pr-delivery ticket/);
  assert.match(help, /pr-delivery intake/);
  assert.match(help, /pr-delivery reply/);
  assert.match(help, /pr-delivery openspec.*archive/);
  assert.match(help, /pr-delivery console/);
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

test("Regression (v2.7.4): Monorepo sub-apps resolve enclosing Git root openspec/ and lockfile package manager", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "monorepo-os-"));
  try {
    // 1. Monorepo with openspec/ + yarn.lock at Git root, sub-app at apps/advertiser
    const monoRoot = path.join(tmp, "adpul-frontend");
    const subApp = path.join(monoRoot, "apps", "advertiser");
    fs.mkdirSync(subApp, { recursive: true });
    execFileSync("git", ["-C", monoRoot, "init", "-q"]);
    fs.writeFileSync(path.join(monoRoot, "yarn.lock"), "# yarn lockfile v1\n");
    fs.writeFileSync(
      path.join(subApp, "package.json"),
      JSON.stringify({ name: "advertiser", scripts: { test: "vitest run" } })
    );

    // Initialize OpenSpec at monorepo root with a valid change
    initOpenSpecLocal(monoRoot);
    const chDir = path.join(monoRoot, "openspec", "changes", "mono-feature");
    fs.mkdirSync(path.join(chDir, "specs", "adv"), { recursive: true });
    fs.writeFileSync(path.join(chDir, "proposal.md"), "# Monorepo Feature\n\n## Why\nMonorepo test.\n");
    fs.writeFileSync(path.join(chDir, "tasks.md"), "- [x] Done\n");
    fs.writeFileSync(
      path.join(chDir, "specs", "adv", "spec.md"),
      "## ADDED Requirements\n\n### Requirement: Sub-app Validation\nThe system SHALL resolve monorepo root.\n\n#### Scenario: Works from sub-app\n- **WHEN** validated from apps/advertiser\n- **THEN** uses monorepo root openspec\n"
    );

    const resolved = resolveOpenSpecRoot(subApp);
    assert.equal(resolved.found, true);
    assert.equal(resolved.inheritedFromParent, true);
    assert.equal(resolved.root, monoRoot);

    const listed = listOpenSpecChanges(subApp);
    assert.equal(listed.initialized, true);
    assert.equal(listed.inheritedFromParent, true);
    assert.equal(listed.projectDir, monoRoot);
    assert.equal(listed.changes.length, 1);
    assert.equal(listed.changes[0].id, "mono-feature");

    const val = validateOpenSpec(subApp, "mono-feature");
    assert.equal(val.passed, true, `monorepo validate failed: ${val.raw}`);

    // initOpenSpecLocal from sub-app MUST reuse monorepo root instead of creating duplicate apps/advertiser/openspec/
    const reinit = initOpenSpecLocal(subApp);
    assert.equal(reinit.alreadyInitialized, true);
    assert.equal(reinit.projectDir, monoRoot);
    assert.equal(fs.existsSync(path.join(subApp, "openspec")), false);

    // detectProjectTestCommand MUST find yarn.lock at monorepo root -> "yarn test"
    assert.equal(detectProjectTestCommand(subApp), "yarn test");

    // 2. Non-Git directory MUST NOT escape upward to an unrelated parent openspec/
    const outsideParent = path.join(tmp, "non-git-parent");
    const outsideChild = path.join(outsideParent, "child");
    fs.mkdirSync(path.join(outsideParent, "openspec"), { recursive: true });
    fs.mkdirSync(outsideChild, { recursive: true });
    const nonGitResolved = resolveOpenSpecRoot(outsideChild);
    assert.equal(nonGitResolved.found, false);
    assert.equal(nonGitResolved.root, outsideChild);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
