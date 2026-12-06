/**
 * Pure Node.js Pre-Commit / Pre-Push Security & Secret Hygiene Scanner.
 * Zero temp files, zero Bash/grep portability traps.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { canonicalPathSafe } from "./utils/fs-utils.js";

export interface SecretFinding {
  file: string;
  line: number;
  rule: string;
}

export interface SecurityScanResult {
  mode: "dir" | "staged";
  target: string;
  findings: SecretFinding[];
  forbiddenFiles: string[];
  passed: boolean;
}

const GIT_MAX_BUFFER = 20 * 1024 * 1024;
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  "dist",
  "build",
  "evidence",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "coverage",
  "vendor",
  "target",
]);
const FORBIDDEN_FILE_RE = /(^|\/)\.env($|\.)|\.(pem|key|p12|pfx)$|\.auth\.json$/i;
const SAFE_ENV_TEMPLATE_RE = /\.(?:example|sample|template|dist)$/i;

const SECRET_RULES: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: "GitHub Token", re: /\b(?:ghp|gho)_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub Fine-Grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "OpenAI/Anthropic Key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "Stripe Live Key", re: /\bsk_live_[A-Za-z0-9]{20,}\b/ },
  { name: "Slack Token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Slack Webhook URL", re: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{16,}/ },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Database URL with Credentials", re: /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s"']+:[^@\s"']{6,}@[^\s"']+/i },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "Bearer Header", re: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{16,}/i },
  { name: "Private Key Block", re: /BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY/ },
  {
    name: "Hardcoded Secret Assignment",
    re: /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9_]*?(?:API_?KEY|ACCESS_?TOKEN|AUTH_?TOKEN|BEARER_?TOKEN|GITHUB_?TOKEN|SECRET_?KEY|CLIENT_?SECRET|SIGNING_?SECRET|WEBHOOK_?SECRET|PRIVATE_?KEY|(?:DB|DATABASE)_?PASSWORD))\s*[:=]\s*["'][A-Za-z0-9_/+=-]{16,}["']/i,
  },
  {
    name: "Hardcoded Env Secret",
    re: /\b[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|BEARER_TOKEN|GITHUB_TOKEN|SECRET_KEY|CLIENT_SECRET|SIGNING_SECRET|WEBHOOK_SECRET|PRIVATE_KEY|(?:DB|DATABASE)_PASSWORD)\s*=\s*[A-Za-z0-9_/+=-]{16,}(?=\s|$|#)/,
  },
];

function resolveGitRoot(dir: string): string | null {
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return out ? canonicalPathSafe(out) : null;
  } catch {
    return null;
  }
}

function isSelfWorkflowRepo(rootDir: string): boolean {
  const pkgPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { name?: string };
    return pkg.name === "ai-pr-delivery-workflow";
  } catch {
    return false;
  }
}

function shouldSkipSelfTestFile(rel: string, isSelfRepo: boolean): boolean {
  if (!isSelfRepo) return false;
  return rel === "src/security-scan.ts" || (rel.startsWith("tests/") && rel.endsWith(".test.ts"));
}

function isBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function scanTextForSecrets(text: string, fileLabel: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      if (rule.re.test(line)) {
        findings.push({
          file: fileLabel,
          line: i + 1,
          rule: rule.name,
        });
      }
    }
  }
  return findings;
}

function walkFiles(dir: string, rootDir: string, acc: Array<{ full: string; rel: string }> = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, acc);
    } else if (entry.isFile()) {
      acc.push({ full, rel });
    }
  }
  return acc;
}

function listCandidateFiles(root: string, gitRoot: string | null): Array<{ full: string; rel: string }> {
  if (gitRoot) {
    try {
      const raw = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], {
        encoding: "utf-8",
        maxBuffer: GIT_MAX_BUFFER,
      });
      return raw
        .split("\0")
        .filter(Boolean)
        .map((rel) => {
          const full = path.resolve(root, rel);
          const repoRel = path.relative(gitRoot, full).replace(/\\/g, "/");
          return { full, rel: repoRel };
        })
        .filter(({ full }) => fs.existsSync(full) && fs.statSync(full).isFile());
    } catch {
      // Fall back to filesystem walk if git ls-files fails
    }
  }
  return walkFiles(root, root);
}

export function scanDirectory(targetDir: string): SecurityScanResult {
  const root = canonicalPathSafe(targetDir);
  const gitRoot = resolveGitRoot(root);
  const findings: SecretFinding[] = [];
  const forbiddenFiles: string[] = [];
  const selfRepo = isSelfWorkflowRepo(gitRoot || root);

  const candidates = listCandidateFiles(root, gitRoot);
  for (const { full, rel } of candidates) {
    if (shouldSkipSelfTestFile(rel, selfRepo)) continue;
    const buf = fs.readFileSync(full);
    if (buf.length > 2 * 1024 * 1024 || isBinary(buf)) continue;
    findings.push(...scanTextForSecrets(buf.toString("utf-8"), rel));
  }

  const seenForbidden = new Set<string>();
  const addForbidden = (fileRel: string): void => {
    if (FORBIDDEN_FILE_RE.test(fileRel) && !SAFE_ENV_TEMPLATE_RE.test(fileRel) && !seenForbidden.has(fileRel)) {
      seenForbidden.add(fileRel);
      forbiddenFiles.push(fileRel);
    }
  };

  for (const { rel } of candidates) {
    addForbidden(rel);
  }

  if (gitRoot) {
    const tracked = execFileSync("git", ["-C", root, "ls-files", "--", "."], {
      encoding: "utf-8",
      maxBuffer: GIT_MAX_BUFFER,
    })
      .split(/\r?\n/)
      .filter(Boolean);
    for (const f of tracked) {
      const full = path.resolve(root, f);
      const repoRel = path.relative(gitRoot, full).replace(/\\/g, "/");
      addForbidden(repoRel);
    }
  }

  return {
    mode: "dir",
    target: root,
    findings,
    forbiddenFiles,
    passed: findings.length === 0 && forbiddenFiles.length === 0,
  };
}

export function scanStagedDiff(repoDir: string): SecurityScanResult {
  const root = canonicalPathSafe(repoDir);
  const gitRoot = resolveGitRoot(root);
  const findings: SecretFinding[] = [];
  const forbiddenFiles: string[] = [];
  const selfRepo = isSelfWorkflowRepo(gitRoot || root);

  const stagedFiles = execFileSync("git", ["-C", root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "--", "."], {
    encoding: "utf-8",
    maxBuffer: GIT_MAX_BUFFER,
  })
    .split(/\r?\n/)
    .filter(Boolean);

  for (const f of stagedFiles) {
    if (FORBIDDEN_FILE_RE.test(f) && !SAFE_ENV_TEMPLATE_RE.test(f)) {
      forbiddenFiles.push(f);
    }
  }

  const diffArgs = ["-C", root, "diff", "--cached", "-U0", "--", "."];
  if (selfRepo) {
    diffArgs.push(":(top,exclude)src/security-scan.ts", ":(top,exclude)tests/*.test.ts");
  }
  const diff = execFileSync("git", diffArgs, {
    encoding: "utf-8",
    maxBuffer: GIT_MAX_BUFFER,
  });

  let currentFile = "<staged>";
  let currentLine = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
      currentLine = 0;
    } else if (line.startsWith("@@ ")) {
      const m = line.match(/\+(\d+)(?:,\d+)?/);
      if (m) currentLine = Number(m[1]);
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      for (const f of scanTextForSecrets(line.slice(1), currentFile)) {
        findings.push({ ...f, line: currentLine > 0 ? currentLine : 1 });
      }
      if (currentLine > 0) currentLine += 1;
    }
  }

  return {
    mode: "staged",
    target: root,
    findings,
    forbiddenFiles,
    passed: findings.length === 0 && forbiddenFiles.length === 0,
  };
}
