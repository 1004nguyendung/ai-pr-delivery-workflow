/**
 * Real OpenSpec (`@fission-ai/openspec`) Workspace Bridge.
 *
 * Connects OpenSpec's real Spec-Driven Development lifecycle
 * (`init-local -> propose -> validate --strict -> apply -> verify -> archive`)
 * directly into `pr-delivery` CLI, Console UI, and Playwright visual verification.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseOpenSpec, renderVisualVerifyScript, type OpenSpecScenario } from "./openspec-parser.js";
import { canonicalPathSafe } from "./utils/fs-utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled location is dist/src/openspec-bridge.js -> 2 levels up is repository root
const REPO_ROOT = path.resolve(__dirname, "..", "..");

export interface TasksProgress {
  done: number;
  total: number;
  pct: number;
}

export interface OpenSpecChangeSummary {
  id: string;
  summary: string;
  hasProposal: boolean;
  hasDesign: boolean;
  hasTasks: boolean;
  specFiles: string[];
  scenariosCount: number;
  scenarios: OpenSpecScenario[];
  tasks: TasksProgress;
}

export interface OpenSpecWorkspaceInfo {
  initialized: boolean;
  projectDir: string;
  openspecDir: string;
  inheritedFromParent?: boolean;
  changes: OpenSpecChangeSummary[];
  mainSpecsCount: number;
}

export interface ResolvedOpenSpecRoot {
  root: string;
  openspecDir: string;
  found: boolean;
  inheritedFromParent: boolean;
}

/**
 * Resolve the effective OpenSpec workspace root for `projectDir`.
 * Supports monorepo sub-apps (e.g. `<repo>/apps/advertiser`) where `openspec/`
 * lives at the enclosing Git repository root (`<repo>/openspec/`).
 * Never escapes above the enclosing `.git` boundary, and never walks up when
 * `projectDir` is not inside a Git repository.
 */
export function resolveOpenSpecRoot(projectDir = process.cwd()): ResolvedOpenSpecRoot {
  const start = path.resolve(projectDir);
  const directDir = path.join(start, "openspec");
  if (fs.existsSync(directDir)) {
    return { root: start, openspecDir: directDir, found: true, inheritedFromParent: false };
  }

  const ancestors: string[] = [];
  let cur = start;
  let gitRoot: string | null = null;
  while (true) {
    ancestors.push(cur);
    if (fs.existsSync(path.join(cur, ".git"))) {
      gitRoot = cur;
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  if (gitRoot) {
    for (const candidate of ancestors) {
      const candidateOpenSpec = path.join(candidate, "openspec");
      if (fs.existsSync(candidateOpenSpec)) {
        return {
          root: candidate,
          openspecDir: candidateOpenSpec,
          found: true,
          inheritedFromParent: candidate !== start,
        };
      }
    }
  }

  return { root: start, openspecDir: directDir, found: false, inheritedFromParent: false };
}

export interface OpenSpecValidationResult {
  passed: boolean;
  exitCode: number;
  changeId: string;
  raw: string;
  report: unknown;
}

export interface OpenSpecScaffoldResult {
  changeId: string;
  scenariosCount: number;
  outPath: string;
}

export interface OpenSpecInitLocalResult {
  projectDir: string;
  openspecDir: string;
  alreadyInitialized: boolean;
  excludePath: string | null;
  excludeAdded: boolean;
  excludeSkippedTracked?: boolean;
}

export interface OpenSpecArchiveResult {
  passed: boolean;
  exitCode: number;
  changeId: string;
  raw: string;
  report: unknown;
}

function resolveOpenSpecCommand(): { cmd: string; prefixArgs: string[] } {
  const jsEntry = path.join(REPO_ROOT, "node_modules", "@fission-ai", "openspec", "bin", "openspec.js");
  if (fs.existsSync(jsEntry)) {
    return { cmd: process.execPath, prefixArgs: [jsEntry] };
  }
  const binName = process.platform === "win32" ? "openspec.cmd" : "openspec";
  const localBin = path.join(REPO_ROOT, "node_modules", ".bin", binName);
  if (fs.existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [] };
  }
  return { cmd: binName, prefixArgs: [] };
}

export function resolveOpenSpecBin(): string {
  const { cmd, prefixArgs } = resolveOpenSpecCommand();
  return prefixArgs[0] || cmd;
}

function execOpenSpec(args: string[], cwd: string): string {
  const { cmd, prefixArgs } = resolveOpenSpecCommand();
  return execFileSync(cmd, [...prefixArgs, ...args], {
    cwd,
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 60000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function walkSpecFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSpecFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      acc.push(full);
    }
  }
  return acc;
}

export function parseTasksProgress(tasksMarkdown: string): TasksProgress {
  let done = 0;
  let total = 0;
  for (const line of String(tasksMarkdown || "").split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s+/);
    if (m) {
      total += 1;
      if (m[1].toLowerCase() === "x") done += 1;
    }
  }
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

export function listOpenSpecChanges(projectDir = process.cwd()): OpenSpecWorkspaceInfo {
  const resolved = resolveOpenSpecRoot(projectDir);
  const root = resolved.root;
  const openspecDir = resolved.openspecDir;
  const changesDir = path.join(openspecDir, "changes");
  const specsDir = path.join(openspecDir, "specs");

  if (!resolved.found) {
    return {
      initialized: false,
      projectDir: root,
      openspecDir,
      changes: [],
      mainSpecsCount: 0,
    };
  }

  const mainSpecsCount = walkSpecFiles(specsDir).length;
  const changes: OpenSpecChangeSummary[] = [];

  if (fs.existsSync(changesDir)) {
    for (const entry of fs.readdirSync(changesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "archive" || entry.name.startsWith(".")) continue;
      const changeDir = path.join(changesDir, entry.name);
      const proposalPath = path.join(changeDir, "proposal.md");
      const designPath = path.join(changeDir, "design.md");
      const tasksPath = path.join(changeDir, "tasks.md");
      const changeSpecsDir = path.join(changeDir, "specs");

      const specFiles = walkSpecFiles(changeSpecsDir).sort();
      const scenarios: OpenSpecScenario[] = [];
      for (const sf of specFiles) {
        const parsed = parseOpenSpec(fs.readFileSync(sf, "utf-8"));
        for (const sc of parsed) {
          scenarios.push({
            ...sc,
            acId: `AC-${scenarios.length + 1}`,
            specFile: path.relative(changeDir, sf).replace(/\\/g, "/"),
          });
        }
      }

      const tasksProgress = fs.existsSync(tasksPath)
        ? parseTasksProgress(fs.readFileSync(tasksPath, "utf-8"))
        : { done: 0, total: 0, pct: 0 };

      let summary = entry.name;
      if (fs.existsSync(proposalPath)) {
        const firstHeading = fs
          .readFileSync(proposalPath, "utf-8")
          .split(/\r?\n/)
          .find((l) => l.trim().startsWith("#"));
        if (firstHeading) summary = firstHeading.replace(/^#+\s*/, "").trim();
      }

      changes.push({
        id: entry.name,
        summary,
        hasProposal: fs.existsSync(proposalPath),
        hasDesign: fs.existsSync(designPath),
        hasTasks: fs.existsSync(tasksPath),
        specFiles: specFiles.map((f) => path.relative(changeDir, f).replace(/\\/g, "/")),
        scenariosCount: scenarios.length,
        scenarios,
        tasks: tasksProgress,
      });
    }
  }

  return {
    initialized: true,
    projectDir: root,
    openspecDir,
    ...(resolved.inheritedFromParent ? { inheritedFromParent: true } : {}),
    changes: changes.sort((a, b) => a.id.localeCompare(b.id)),
    mainSpecsCount,
  };
}

export function validateOpenSpec(projectDir = process.cwd(), changeId: string | null = null): OpenSpecValidationResult {
  const resolved = resolveOpenSpecRoot(projectDir);
  const root = resolved.root;
  if (!resolved.found) {
    throw new Error(`No openspec/ directory found in ${root}. Run 'pr-delivery openspec init-local' first.`);
  }

  const args = ["validate"];
  if (changeId) {
    args.push(changeId, "--type", "change");
  } else {
    args.push("--all");
  }
  args.push("--strict", "--json", "--no-interactive");

  let stdout = "";
  let exitCode = 0;
  try {
    stdout = execOpenSpec(args, root);
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    exitCode = e.status || 1;
    stdout = String(e.stdout || e.stderr || e.message || "");
  }

  let json: unknown = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = null;
  }

  return {
    passed: exitCode === 0,
    exitCode,
    changeId: changeId || "--all",
    raw: stdout.trim(),
    report: json,
  };
}

export function scaffoldFromOpenSpecChange(
  projectDir: string,
  changeId: string,
  outPath: string
): OpenSpecScaffoldResult {
  const info = listOpenSpecChanges(projectDir);
  if (!info.initialized) {
    throw new Error(`No openspec/ directory in ${info.projectDir}.`);
  }
  const change = info.changes.find((c) => c.id === changeId);
  if (!change) {
    const avail = info.changes.map((c) => c.id).join(", ") || "(none)";
    throw new Error(`OpenSpec change '${changeId}' not found. Available: ${avail}`);
  }
  if (change.scenarios.length === 0) {
    throw new Error(`OpenSpec change '${changeId}' has 0 '#### Scenario:' blocks in specs/.`);
  }

  const code = renderVisualVerifyScript(change.scenarios, { specName: change.id });
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, code, "utf-8");
  return {
    changeId: change.id,
    scenariosCount: change.scenarios.length,
    outPath: absOut,
  };
}

/**
 * Initialize OpenSpec strictly for local machine use (zero impact on teammates or `.gitignore`).
 * - Runs `openspec init --tools none --no-animation` (creates only `openspec/`, no agent tool dotfiles)
 * - Adds `openspec/` to `<git-common-dir>/info/exclude` (applies across repo and all git worktrees)
 */
export function initOpenSpecLocal(projectDir = process.cwd()): OpenSpecInitLocalResult {
  const requested = path.resolve(projectDir);
  if (!fs.existsSync(requested) || !fs.statSync(requested).isDirectory()) {
    throw new Error(`Project directory does not exist: ${requested}`);
  }

  // If a monorepo ancestor (within the same Git repo) already has openspec/, reuse it
  // rather than creating a duplicate nested openspec/ inside apps/<portal>.
  const resolved = resolveOpenSpecRoot(requested);
  const root = resolved.found ? resolved.root : requested;
  const openspecDir = path.join(root, "openspec");
  const alreadyInitialized = resolved.found;
  if (!alreadyInitialized) {
    execOpenSpec(["init", "--tools", "none", "--no-animation", root], root);
  }

  let excludePath: string | null = null;
  let excludeAdded = false;
  let excludeSkippedTracked = false;
  try {
    const trackedOpenSpec = execFileSync("git", ["-C", root, "ls-files", "--", "openspec"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (trackedOpenSpec) {
      excludeSkippedTracked = true;
    } else {
      const commonDirRaw = execFileSync("git", ["-C", root, "rev-parse", "--git-common-dir"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (commonDirRaw) {
        const commonDir = path.resolve(root, commonDirRaw);
        const topLevelRaw = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        const relFromTop = topLevelRaw
          ? path.relative(canonicalPathSafe(topLevelRaw), canonicalPathSafe(openspecDir)).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
          : "openspec";
        const anchoredRule = `/${relFromTop || "openspec"}/`;
        excludePath = path.join(commonDir, "info", "exclude");
        fs.mkdirSync(path.dirname(excludePath), { recursive: true });
        const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf-8") : "";
        const hasRule = existing.split(/\r?\n/).some((line) => {
          const t = line.trim();
          return t === anchoredRule || t === `${relFromTop}/` || (relFromTop === "openspec" && (t === "openspec/" || t === "/openspec/"));
        });
        if (!hasRule) {
          const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
          fs.appendFileSync(
            excludePath,
            `${prefix}# Local-only OpenSpec workspace (invisible to team / PRs)\n${anchoredRule}\n`,
            "utf-8"
          );
          excludeAdded = true;
        }
      }
    }
  } catch {
    excludePath = null;
  }

  return {
    projectDir: root,
    openspecDir,
    alreadyInitialized,
    excludePath,
    excludeAdded,
    ...(excludeSkippedTracked ? { excludeSkippedTracked: true } : {}),
  };
}

/**
 * Archive a completed OpenSpec change using the bundled `@fission-ai/openspec` binary
 * so target repositories never need a global `openspec` install or `npx` download.
 */
export function archiveOpenSpecChange(
  projectDir: string,
  changeId: string,
  { skipSpecs = false }: { skipSpecs?: boolean } = {}
): OpenSpecArchiveResult {
  const resolved = resolveOpenSpecRoot(projectDir);
  const root = resolved.root;
  const cleanId = String(changeId || "").trim();
  if (!cleanId) {
    throw new Error("Usage: pr-delivery openspec archive <changeId> [--project <dir>] [--skip-specs]");
  }
  if (!resolved.found) {
    throw new Error(`No openspec/ directory found in ${root}. Run 'pr-delivery openspec init-local' first.`);
  }

  const args = ["archive", cleanId, "--yes", "--json"];
  if (skipSpecs) args.push("--skip-specs");

  let stdout = "";
  let exitCode = 0;
  try {
    stdout = execOpenSpec(args, root);
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    exitCode = e.status || 1;
    stdout = String(e.stdout || e.stderr || e.message || "");
  }

  let json: unknown = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = null;
  }

  return {
    passed: exitCode === 0,
    exitCode,
    changeId: cleanId,
    raw: stdout.trim(),
    report: json,
  };
}
