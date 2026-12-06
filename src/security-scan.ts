/**
 * Pure Node.js Pre-Commit / Pre-Push Security & Secret Hygiene Scanner.
 * Zero temp files, zero Bash/grep portability traps.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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

const IGNORED_DIRS = new Set([".git", "node_modules", "__pycache__", "dist", "build", "evidence"]);
const FORBIDDEN_FILE_RE = /(^|\/)\.env($|\.)|\.(pem|key|p12|pfx)$|auth\.json$/i;

const SECRET_RULES: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: "GitHub Token", re: /\b(?:ghp|gho)_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub Fine-Grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "OpenAI/Anthropic Key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "Slack Token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "Bearer Header", re: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{16,}/i },
  { name: "Private Key Block", re: /BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY/ },
  { name: "Hardcoded Secret Assignment", re: /\b(?:API_KEY|ACCESS_TOKEN|SECRET_KEY)\s*[:=]\s*["']?[A-Za-z0-9_/-]{16,}/ },
];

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

export function scanDirectory(targetDir: string): SecurityScanResult {
  const root = path.resolve(targetDir);
  const findings: SecretFinding[] = [];
  const forbiddenFiles: string[] = [];

  for (const { full, rel } of walkFiles(root, root)) {
    if (rel === "src/security-scan.ts" || rel.startsWith("tests/")) continue;
    const buf = fs.readFileSync(full);
    if (buf.length > 2 * 1024 * 1024 || isBinary(buf)) continue;
    findings.push(...scanTextForSecrets(buf.toString("utf-8"), rel));
  }

  if (fs.existsSync(path.join(root, ".git"))) {
    const tracked = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf-8" })
      .split(/\r?\n/)
      .filter(Boolean);
    for (const f of tracked) {
      if (FORBIDDEN_FILE_RE.test(f) && !f.endsWith(".example")) {
        forbiddenFiles.push(f);
      }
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
  const root = path.resolve(repoDir);
  const findings: SecretFinding[] = [];
  const forbiddenFiles: string[] = [];

  const stagedFiles = execFileSync("git", ["-C", root, "diff", "--cached", "--name-only"], {
    encoding: "utf-8",
  })
    .split(/\r?\n/)
    .filter(Boolean);

  for (const f of stagedFiles) {
    if (FORBIDDEN_FILE_RE.test(f) && !f.endsWith(".example")) {
      forbiddenFiles.push(f);
    }
  }

  const diff = execFileSync(
    "git",
    ["-C", root, "diff", "--cached", "-U0", "--", ".", ":(exclude)src/security-scan.ts", ":(exclude)tests/*"],
    { encoding: "utf-8" }
  );

  let currentFile = "<staged>";
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      findings.push(...scanTextForSecrets(line.slice(1), currentFile));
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
