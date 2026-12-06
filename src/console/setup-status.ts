/**
 * Live local-machine setup detector for Console Quick Start onboarding (`GET /api/setup-status`).
 * Checks real files on disk & active workspace settings — zero fabricated defaults.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHomePath } from "../utils/fs-utils.js";
import { getActiveProfile, resolveProfileApps, type DeliveryConfig } from "./config-store.js";
import { listEvidenceRuns } from "./evidence-store.js";

export interface SetupStatusSnapshot {
  platform: NodeJS.Platform;
  repoRoot: string;
  install: {
    ready: boolean;
    antigravity: boolean;
    claude: boolean;
    cliLinked: boolean;
    installCmd: string;
  };
  workspace: {
    ready: boolean;
    profileName: string;
    hasAppsOrFe: boolean;
    hasBe: boolean;
    hasWorkingDir: boolean;
    missingItems: string[];
  };
  backlog: {
    ready: boolean;
    hasSpaceHost: boolean;
    hasApiKey: boolean;
  };
  auth: {
    appAuthReady: boolean;
    githubAuthReady: boolean;
  };
  verified: {
    ready: boolean;
    evidenceRunsCount: number;
  };
  completedCoreSteps: number;
  totalCoreSteps: number;
  allCoreReady: boolean;
}

export function inspectSetupStatus(
  config: DeliveryConfig,
  repoRoot: string,
  { homeDir = process.env.PR_DELIVERY_HOME || os.homedir() }: { homeDir?: string } = {}
): SetupStatusSnapshot {
  const home = path.resolve(homeDir);
  const antigravity =
    fs.existsSync(path.join(home, ".gemini", "config", "skills", "pr-delivery", "SKILL.md")) &&
    fs.existsSync(path.join(home, ".gemini", "config", "rules", "pr-delivery-triggers.md"));
  const claude =
    fs.existsSync(path.join(home, ".claude", "skills", "pr-delivery", "SKILL.md")) &&
    fs.existsSync(path.join(home, ".claude", "rules", "pr-delivery-triggers.md"));
  const cliBin = process.platform === "win32" ? "pr-delivery.cmd" : "pr-delivery";
  const cliLinked = fs.existsSync(path.join(home, ".local", "bin", cliBin));
  const installReady = (antigravity || claude) && cliLinked;
  const installCmd =
    process.platform === "win32" ? ".\\install.ps1; .\\install.ps1 -Check" : "./install.sh && ./install.sh --check";

  const profile = getActiveProfile(config);
  const apps = resolveProfileApps(profile);
  const hasAppsOrFe = apps.some((a) => Boolean(a.url)) || Boolean(profile.feUrl);
  const hasBe = profile.envMode === "deployed" || Boolean(profile.beUrl);
  const candidateCwds = [
    ...apps.map((a) => a.cwd),
    profile.feCwd,
    profile.beCwd,
  ].filter((d): d is string => Boolean(d));
  const hasWorkingDir = candidateCwds.some((d) => fs.existsSync(expandHomePath(d)));

  const missingItems: string[] = [];
  if (!hasAppsOrFe) missingItems.push("Frontend App URL");
  if (!hasBe) missingItems.push("Backend API URL");
  if (!hasWorkingDir) missingItems.push("Working Directory");
  const workspaceReady = missingItems.length === 0;

  const hasSpaceHost = Boolean(config.integrations?.backlogSpaceHost);
  const hasApiKey = Boolean(config.integrations?.backlogApiKey || process.env.BACKLOG_API_KEY);
  const backlogReady = hasSpaceHost && hasApiKey;

  const appStateCandidates = [...apps.map((a) => a.storageState), profile.storageState].filter((p): p is string =>
    Boolean(p)
  );
  const appAuthReady = appStateCandidates.some((p) => fs.existsSync(expandHomePath(p)));
  const ghStatePath = expandHomePath(process.env.PR_DELIVERY_GITHUB_AUTH || config.integrations?.githubAuthState);
  const githubAuthReady = Boolean(ghStatePath && fs.existsSync(ghStatePath));

  const evidenceRunsCount = listEvidenceRuns(config.evidenceRoot).length;
  const verifiedReady = evidenceRunsCount > 0;

  const coreFlags = [installReady, workspaceReady, backlogReady, verifiedReady];
  const completedCoreSteps = coreFlags.filter(Boolean).length;

  return {
    platform: process.platform,
    repoRoot: path.resolve(repoRoot),
    install: {
      ready: installReady,
      antigravity,
      claude,
      cliLinked,
      installCmd,
    },
    workspace: {
      ready: workspaceReady,
      profileName: profile.name,
      hasAppsOrFe,
      hasBe,
      hasWorkingDir,
      missingItems,
    },
    backlog: {
      ready: backlogReady,
      hasSpaceHost,
      hasApiKey,
    },
    auth: {
      appAuthReady,
      githubAuthReady,
    },
    verified: {
      ready: verifiedReady,
      evidenceRunsCount,
    },
    completedCoreSteps,
    totalCoreSteps: coreFlags.length,
    allCoreReady: completedCoreSteps === coreFlags.length,
  };
}
