/**
 * Real Local Workspace & Monorepo Auto-Detector.
 * Scans an existing directory on disk (package.json, vite/next configs, lockfile,
 * git remote, and strictly public *_API_URL env vars) — zero fabricated values.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHomePath } from "../utils/fs-utils.js";
import type { FrontendAppConfig } from "./config-store.js";
import type { EnvMode } from "../env-orchestrator.js";

export interface DetectedWorkspace {
  folder: string;
  gitRoot: string | null;
  workspaceName: string;
  repo: string;
  packageManager: "yarn" | "pnpm" | "bun" | "npm" | null;
  isMonorepo: boolean;
  envMode: EnvMode;
  beUrl: string;
  beCwd: string;
  beCmd: string;
  beTestCmd: string;
  apps: FrontendAppConfig[];
  notes: string[];
}

const PUBLIC_API_URL_KEY_RE =
  /^(?:(?:VITE|NEXT_PUBLIC|REACT_APP|NUXT_PUBLIC|PUBLIC)_(?:[A-Z0-9_]*?)?(?:API|BACKEND|SERVER)(?:_[A-Z0-9_]*)?_URL|API_(?:BASE_)?URL)$/;

function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function slugify(raw: string): string {
  return (
    String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "app"
  );
}

function findGitRoot(startDir: string): string | null {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export function parseGitRemoteSlug(remoteUrl: string): string {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return "";
  // Handles https://github.com/org/repo.git, git@github.com:org/repo.git,
  // SSH host aliases like git@github.com-alias:AdPulHQ/adpul-frontend.git,
  // and ssh://git@host/org/repo.git
  const sshScp = raw.match(/^[^@\s]+@[^:\s]+:([^/\s]+\/[^/\s]+?)(?:\.git)?$/);
  if (sshScp) return sshScp[1];
  try {
    const parsed = new URL(raw);
    const parts = parsed.pathname
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.git$/i, "")
      .split("/")
      .filter(Boolean);
    if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  } catch {
    // ignore unparseable remote URL
  }
  return "";
}

function detectGitRemoteRepo(dir: string): string {
  try {
    const out = execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 3000,
    }).trim();
    return parseGitRemoteSlug(out);
  } catch {
    return "";
  }
}

function detectPackageManager(startDir: string, stopDir: string | null): "yarn" | "pnpm" | "bun" | "npm" {
  let cur = path.resolve(startDir);
  const boundary = stopDir ? path.resolve(stopDir) : null;
  while (true) {
    if (fs.existsSync(path.join(cur, "pnpm-lock.yaml"))) return "pnpm";
    if (fs.existsSync(path.join(cur, "yarn.lock"))) return "yarn";
    if (fs.existsSync(path.join(cur, "bun.lockb")) || fs.existsSync(path.join(cur, "bun.lock"))) return "bun";
    if (fs.existsSync(path.join(cur, "package-lock.json"))) return "npm";
    if (boundary && cur === boundary) break;
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "npm";
}

interface PackageJsonLite {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(dir: string): PackageJsonLite | null {
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as PackageJsonLite;
  } catch {
    return null;
  }
}

function extractPortFromConfig(appDir: string, devScript: string): number | null {
  // 1. Explicit flag in package.json dev script (--port 5174, -p 3001, PORT=4000)
  const scriptMatch =
    devScript.match(/(?:--port|-p)[=\s]+(\d{2,5})\b/) || devScript.match(/\bPORT=(\d{2,5})\b/);
  if (scriptMatch) {
    const p = Number(scriptMatch[1]);
    if (p >= 80 && p <= 65535) return p;
  }

  // 2. Vite config server.port
  for (const cfgName of ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"]) {
    const cfgPath = path.join(appDir, cfgName);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const content = fs.readFileSync(cfgPath, "utf-8");
      const serverBlock = content.match(/\bserver\s*:\s*\{[\s\S]{0,600}?\}/);
      const portMatch = serverBlock?.[0].match(/\bport\s*:\s*(\d{2,5})\b/);
      if (portMatch) {
        const p = Number(portMatch[1]);
        if (p >= 80 && p <= 65535) return p;
      }
    } catch {
      // ignore unreadable config
    }
  }

  return null;
}

function isFrontendPackage(pkg: PackageJsonLite): boolean {
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const devScript = String(pkg.scripts?.dev || pkg.scripts?.start || "");
  if (/\b(?:vite|next|nuxt|astro|react-scripts|webpack-dev-server|svelte-kit|ng serve)\b/.test(devScript)) {
    return true;
  }
  return Boolean(
    deps.vite ||
      deps.next ||
      deps.nuxt ||
      deps.react ||
      deps.vue ||
      deps.svelte ||
      deps["@angular/core"] ||
      deps["react-scripts"]
  );
}

function buildStartCommand(pkg: PackageJsonLite, pm: "yarn" | "pnpm" | "bun" | "npm"): string {
  const devScript = String(pkg.scripts?.dev || "");
  const startScript = String(pkg.scripts?.start || "");
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const runPrefix = pm === "npm" ? "npm run" : pm;
  const npmDash = pm === "npm" ? " --" : "";

  if (devScript) {
    if (/\bvite\b/.test(devScript) || deps.vite) {
      return `${runPrefix} dev${npmDash} --port $PORT --strictPort`;
    }
    if (/\bnext\b/.test(devScript) || deps.next) {
      return `${runPrefix} dev${npmDash} -p $PORT`;
    }
    if (/\bnuxt\b/.test(devScript) || deps.nuxt) {
      return `${runPrefix} dev${npmDash} --port $PORT`;
    }
    return `${runPrefix} dev`;
  }
  if (startScript) {
    return `${runPrefix} start`;
  }
  return "";
}

function buildTestCommand(pkg: PackageJsonLite, pm: "yarn" | "pnpm" | "bun" | "npm"): string {
  const testScript = String(pkg.scripts?.test || "");
  if (!testScript || testScript.includes("no test specified")) return "";
  return `${pm} test`;
}

function extractPublicApiUrlFromEnvFiles(dirs: string[]): string {
  const envNames = [".env.local", ".env.development.local", ".env.development", ".env"];
  for (const dir of dirs) {
    for (const name of envNames) {
      const envPath = path.join(dir, name);
      if (!fs.existsSync(envPath)) continue;
      try {
        const lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          const eq = line.indexOf("=");
          if (eq <= 0) continue;
          const key = line.slice(0, eq).trim();
          if (!PUBLIC_API_URL_KEY_RE.test(key)) continue;
          const val = line
            .slice(eq + 1)
            .trim()
            .replace(/^["']|["']$/g, "")
            .trim();
          if (/^https?:\/\/[^\s]+$/i.test(val)) {
            return val;
          }
        }
      } catch {
        // ignore unreadable env file
      }
    }
  }
  return "";
}

function isLocalUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function detectWorkspaceFromPath(rawFolderPath: string): DetectedWorkspace {
  const folder = expandHomePath(String(rawFolderPath || "").trim());
  if (!folder) {
    throw new Error("Please enter a local project folder path to auto-detect.");
  }
  const absFolder = path.resolve(folder);
  if (!fs.existsSync(absFolder) || !fs.statSync(absFolder).isDirectory()) {
    throw new Error(`Directory not found: ${absFolder}`);
  }

  const gitRoot = findGitRoot(absFolder);
  const scanRoot = absFolder;
  const repo = detectGitRemoteRepo(gitRoot || scanRoot);
  const repoBasename = path.basename(gitRoot || scanRoot);
  const workspaceName = titleCaseSlug(repoBasename) || repoBasename;
  const workspaceSlug = slugify(repoBasename);
  const notes: string[] = [];

  const hasNodeMarker = (dir: string | null): boolean =>
    Boolean(
      dir &&
        (fs.existsSync(path.join(dir, "package.json")) ||
          fs.existsSync(path.join(dir, "yarn.lock")) ||
          fs.existsSync(path.join(dir, "pnpm-lock.yaml")) ||
          fs.existsSync(path.join(dir, "bun.lock")) ||
          fs.existsSync(path.join(dir, "bun.lockb")) ||
          fs.existsSync(path.join(dir, "package-lock.json")))
    );
  const pm = hasNodeMarker(scanRoot) || hasNodeMarker(gitRoot) ? detectPackageManager(scanRoot, gitRoot) : null;

  const apps: FrontendAppConfig[] = [];
  const usedPorts = new Set<number>();
  const allocDefaultPort = (preferred: number): number => {
    let p = preferred;
    while (usedPorts.has(p)) p += 1;
    usedPorts.add(p);
    return p;
  };

  let isMonorepo = false;
  const appsParentDir = path.join(scanRoot, "apps");
  if (fs.existsSync(appsParentDir) && fs.statSync(appsParentDir).isDirectory()) {
    const subDirs = fs
      .readdirSync(appsParentDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of subDirs) {
      const appDir = path.join(appsParentDir, entry.name);
      const pkg = readPackageJson(appDir);
      if (!pkg) continue;
      if (!isFrontendPackage(pkg)) continue;
      const effectivePm = pm || detectPackageManager(appDir, gitRoot);
      const devScript = String(pkg.scripts?.dev || pkg.scripts?.start || "");
      const detectedPort = extractPortFromConfig(appDir, devScript);
      const fallbackBase = /\bnext\b/.test(devScript) ? 3000 : 5173;
      const port = detectedPort ? (usedPorts.add(detectedPort), detectedPort) : allocDefaultPort(fallbackBase);
      const id = slugify(entry.name);
      apps.push({
        id,
        name: titleCaseSlug(entry.name),
        url: `http://localhost:${port}`,
        healthUrl: "",
        cmd: buildStartCommand(pkg, effectivePm),
        cwd: appDir,
        storageState: path.join(os.homedir(), `.pr-delivery-${workspaceSlug}-${id}.auth.json`),
        testCmd: buildTestCommand(pkg, effectivePm),
        repo,
      });
    }
    if (apps.length > 0) {
      isMonorepo = true;
      notes.push(`Detected monorepo with ${apps.length} frontend app(s) under apps/.`);
    }
  }

  // Fallback: single frontend app directly in scanRoot
  if (apps.length === 0) {
    const rootPkg = readPackageJson(scanRoot);
    if (rootPkg && isFrontendPackage(rootPkg)) {
      const effectivePm = pm || "npm";
      const devScript = String(rootPkg.scripts?.dev || rootPkg.scripts?.start || "");
      const detectedPort = extractPortFromConfig(scanRoot, devScript);
      const fallbackBase = /\bnext\b/.test(devScript) ? 3000 : 5173;
      const port = detectedPort || fallbackBase;
      const id = slugify(path.basename(scanRoot));
      apps.push({
        id,
        name: titleCaseSlug(path.basename(scanRoot)),
        url: `http://localhost:${port}`,
        healthUrl: "",
        cmd: buildStartCommand(rootPkg, effectivePm),
        cwd: scanRoot,
        storageState: path.join(os.homedir(), `.pr-delivery-${workspaceSlug}-${id}.auth.json`),
        testCmd: buildTestCommand(rootPkg, effectivePm),
        repo,
      });
      notes.push(`Detected frontend app '${apps[0].name}' on port ${port}.`);
    }
  }

  // Detect backend API URL from strictly public *_API_URL env vars
  const envSearchDirs = [scanRoot, ...apps.map((a) => a.cwd)];
  const beUrl = extractPublicApiUrlFromEnvFiles(envSearchDirs);
  if (beUrl) {
    notes.push(`Detected public Backend API URL from .env: ${beUrl}`);
  }

  // Detect standalone backend repo when no FE apps were detected
  let beCwd = "";
  let beCmd = "";
  let beTestCmd = "";
  if (apps.length === 0) {
    if (fs.existsSync(path.join(scanRoot, "gradlew")) || fs.existsSync(path.join(scanRoot, "gradlew.bat"))) {
      beCwd = scanRoot;
      beCmd = process.platform === "win32" ? "gradlew.bat bootRun" : "./gradlew bootRun";
      beTestCmd = process.platform === "win32" ? "gradlew.bat test" : "./gradlew test";
      notes.push("Detected Gradle backend project.");
    } else if (fs.existsSync(path.join(scanRoot, "go.mod"))) {
      beCwd = scanRoot;
      beCmd = "go run .";
      beTestCmd = "go test ./...";
      notes.push("Detected Go backend project.");
    } else if (fs.existsSync(path.join(scanRoot, "pyproject.toml")) || fs.existsSync(path.join(scanRoot, "pytest.ini"))) {
      beCwd = scanRoot;
      beTestCmd = "pytest";
      notes.push("Detected Python backend project.");
    }
  }

  const envMode: EnvMode = beCwd || (beUrl && isLocalUrl(beUrl)) ? "fullstack-local" : "fe-local-be-dev";
  if (repo) {
    notes.push(`Detected GitHub repo from git origin: ${repo}`);
  }
  if (notes.length === 0) {
    notes.push("Folder verified on disk, but no Vite/Next/React apps or backend build files were found directly inside it.");
  }

  return {
    folder: absFolder,
    gitRoot,
    workspaceName,
    repo,
    packageManager: pm,
    isMonorepo,
    envMode,
    beUrl,
    beCwd,
    beCmd,
    beTestCmd,
    apps,
    notes,
  };
}
