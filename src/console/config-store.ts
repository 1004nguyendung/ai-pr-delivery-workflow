/**
 * Local hot-reloadable configuration store (~/.pr-delivery-config.json, mode 0600).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VALID_ENV_MODES, VALID_PORT_POLICIES, type EnvMode, type PortPolicy } from "../env-orchestrator.js";
import { defaultUsageLogPath } from "../usage-log.js";

export interface FrontendAppConfig {
  id: string;
  name: string;
  url: string;
  healthUrl: string;
  cmd: string;
  cwd: string;
  storageState: string;
  testCmd: string;
  repo: string;
}

export interface ProjectProfile {
  id: string;
  name: string;
  repo: string;
  envMode: EnvMode;
  portPolicy?: PortPolicy;
  feUrl: string;
  beUrl: string;
  feHealthUrl: string;
  beHealthUrl: string;
  feCmd: string;
  feCwd: string;
  beCmd: string;
  beCwd: string;
  verifyScript: string;
  storageState: string;
  ignoreOrigins: string;
  testCmd: string;
  feTestCmd?: string;
  beTestCmd?: string;
  apps?: FrontendAppConfig[];
}

export interface IntegrationsConfig {
  backlogSpaceHost: string;
  backlogApiKey: string;
  backlogApiKeySet?: boolean;
  clearBacklogApiKey?: boolean;
  githubAuthState?: string;
}

export interface DeliveryConfig {
  version: number;
  activeProfileId: string;
  evidenceRoot: string;
  usageLogFile: string;
  webhookUrl: string;
  webhookUrlSet?: boolean;
  clearWebhookUrl?: boolean;
  integrations: IntegrationsConfig;
  profiles: ProjectProfile[];
  updatedAt?: string;
}

export function expandHomePath(raw: string | undefined): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

export function defaultConfigPath(): string {
  return process.env.PR_DELIVERY_CONFIG_FILE || path.join(os.homedir(), ".pr-delivery-config.json");
}

export function defaultEvidenceRoot(): string {
  return process.env.PR_DELIVERY_EVIDENCE_ROOT || path.join(os.tmpdir(), "pr-delivery-evidence");
}

export function createDefaultConfig(): DeliveryConfig {
  return {
    version: 1,
    activeProfileId: "default",
    evidenceRoot: defaultEvidenceRoot(),
    usageLogFile: defaultUsageLogPath(),
    webhookUrl: "",
    integrations: {
      backlogSpaceHost: "",
      backlogApiKey: "",
      githubAuthState: "",
    },
    profiles: [
      {
        id: "default",
        name: "Default Workspace",
        repo: "",
        envMode: "fe-local-be-dev",
        portPolicy: "strict",
        feUrl: "",
        beUrl: "",
        feHealthUrl: "",
        beHealthUrl: "",
        feCmd: "",
        feCwd: "",
        beCmd: "",
        beCwd: "",
        verifyScript: "",
        storageState: "",
        ignoreOrigins: "",
        testCmd: "",
        feTestCmd: "",
        beTestCmd: "",
        apps: [],
      },
    ],
  };
}

export function sanitizeFrontendApp(raw: Partial<FrontendAppConfig> | undefined, idx = 0): FrontendAppConfig {
  const id = String(raw?.id || `app-${idx + 1}`)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 32);
  return {
    id: id || `app-${idx + 1}`,
    name: String(raw?.name || id || `App ${idx + 1}`).trim().slice(0, 60),
    url: String(raw?.url || "").trim(),
    healthUrl: String(raw?.healthUrl || "").trim(),
    cmd: String(raw?.cmd || "").trim(),
    cwd: expandHomePath(raw?.cwd),
    storageState: expandHomePath(raw?.storageState),
    testCmd: String(raw?.testCmd || "").trim(),
    repo: String(raw?.repo || "").trim(),
  };
}

export function sanitizeProfile(raw: Partial<ProjectProfile> | undefined, idx = 0): ProjectProfile {
  const id = String(raw?.id || `profile-${idx + 1}`)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 48);
  const envMode: EnvMode = VALID_ENV_MODES.includes(raw?.envMode as EnvMode)
    ? (raw!.envMode as EnvMode)
    : "fe-local-be-dev";
  const portPolicy: PortPolicy = VALID_PORT_POLICIES.includes(raw?.portPolicy as PortPolicy)
    ? (raw!.portPolicy as PortPolicy)
    : "strict";

  const seenAppIds = new Set<string>();
  const apps: FrontendAppConfig[] = [];
  if (Array.isArray(raw?.apps)) {
    for (let i = 0; i < raw.apps.length; i++) {
      const app = sanitizeFrontendApp(raw.apps[i], i);
      if (seenAppIds.has(app.id)) app.id = `${app.id}-${i + 1}`;
      seenAppIds.add(app.id);
      apps.push(app);
    }
  }

  return {
    id: id || `profile-${idx + 1}`,
    name: String(raw?.name || "Unnamed Workspace").trim().slice(0, 80),
    repo: String(raw?.repo || "").trim(),
    envMode,
    portPolicy,
    feUrl: String(raw?.feUrl || "").trim(),
    beUrl: String(raw?.beUrl || "").trim(),
    feHealthUrl: String(raw?.feHealthUrl || "").trim(),
    beHealthUrl: String(raw?.beHealthUrl || "").trim(),
    feCmd: String(raw?.feCmd || "").trim(),
    feCwd: expandHomePath(raw?.feCwd),
    beCmd: String(raw?.beCmd || "").trim(),
    beCwd: expandHomePath(raw?.beCwd),
    verifyScript: expandHomePath(raw?.verifyScript),
    storageState: expandHomePath(raw?.storageState),
    ignoreOrigins: String(raw?.ignoreOrigins || "").trim(),
    testCmd: String(raw?.testCmd || "").trim(),
    feTestCmd: String(raw?.feTestCmd || "").trim(),
    beTestCmd: String(raw?.beTestCmd || "").trim(),
    apps,
  };
}

export function resolveProfileApps(profile: ProjectProfile): FrontendAppConfig[] {
  if (Array.isArray(profile.apps) && profile.apps.length > 0) {
    return profile.apps;
  }
  if (profile.feUrl || profile.feCwd || profile.feCmd || profile.storageState || profile.feTestCmd) {
    return [
      {
        id: "default",
        name: "Frontend",
        url: profile.feUrl,
        healthUrl: profile.feHealthUrl,
        cmd: profile.feCmd,
        cwd: profile.feCwd,
        storageState: profile.storageState,
        testCmd: profile.feTestCmd || profile.testCmd,
        repo: profile.repo,
      },
    ];
  }
  return [];
}

export function resolveProfileApp(profile: ProjectProfile, appId: string): FrontendAppConfig {
  const cleanId = String(appId || "").trim().toLowerCase();
  const apps = resolveProfileApps(profile);
  const found = apps.find((a) => a.id.toLowerCase() === cleanId);
  if (!found) {
    const available = apps.map((a) => a.id).join(", ") || "(none)";
    throw new Error(
      `[BLOCKED] App '${appId}' is not configured in workspace '${profile.name}' (available: ${available}). Add '${appId}' in Apps & Environments instead of falling back to another app.`
    );
  }
  return found;
}

export function validateAndNormalizeConfig(raw: Partial<DeliveryConfig> | undefined): DeliveryConfig {
  const fallback = createDefaultConfig();
  const input = Array.isArray(raw?.profiles) && raw.profiles.length > 0 ? raw.profiles : fallback.profiles;
  const seen = new Set<string>();
  const profiles: ProjectProfile[] = [];
  for (let i = 0; i < input.length; i++) {
    const p = sanitizeProfile(input[i], i);
    if (seen.has(p.id)) p.id = `${p.id}-${i + 1}`;
    seen.add(p.id);
    profiles.push(p);
  }
  const activeProfileId = raw?.activeProfileId && seen.has(raw.activeProfileId) ? raw.activeProfileId : profiles[0].id;
  return {
    version: 1,
    activeProfileId,
    evidenceRoot: expandHomePath(raw?.evidenceRoot) || fallback.evidenceRoot,
    usageLogFile: expandHomePath(raw?.usageLogFile) || fallback.usageLogFile,
    webhookUrl: String(raw?.webhookUrl || "").trim(),
    integrations: {
      backlogSpaceHost: String(raw?.integrations?.backlogSpaceHost || "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/.*$/, ""),
      backlogApiKey: String(raw?.integrations?.backlogApiKey || "").trim(),
      githubAuthState: expandHomePath(raw?.integrations?.githubAuthState),
    },
    profiles,
    updatedAt: new Date().toISOString(),
  };
}

export function redactConfigForClient(cfg: DeliveryConfig): DeliveryConfig {
  const clone = structuredClone(cfg);
  const hasKey = Boolean(clone?.integrations?.backlogApiKey);
  const hasWebhook = Boolean(clone?.webhookUrl);
  clone.webhookUrl = "";
  clone.webhookUrlSet = hasWebhook;
  delete clone.clearWebhookUrl;
  clone.integrations = {
    backlogSpaceHost: clone?.integrations?.backlogSpaceHost || "",
    backlogApiKey: "",
    backlogApiKeySet: hasKey,
    githubAuthState: clone?.integrations?.githubAuthState || "",
  };
  return clone;
}

export function loadConfig(configPath = defaultConfigPath()): DeliveryConfig {
  if (!fs.existsSync(configPath)) {
    const initial = createDefaultConfig();
    saveConfig(initial, configPath);
    return initial;
  }
  try {
    return validateAndNormalizeConfig(JSON.parse(fs.readFileSync(configPath, "utf-8")) as Partial<DeliveryConfig>);
  } catch {
    return createDefaultConfig();
  }
}

export function saveConfig(nextRaw: Partial<DeliveryConfig> | undefined, configPath = defaultConfigPath()): DeliveryConfig {
  const merged: Partial<DeliveryConfig> = structuredClone(nextRaw || {});
  if (fs.existsSync(configPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(configPath, "utf-8")) as Partial<DeliveryConfig>;
      const existingKey = String(existing?.integrations?.backlogApiKey || "").trim();
      const incomingKey = String(merged?.integrations?.backlogApiKey || "").trim();
      const shouldClear = Boolean(merged?.integrations?.clearBacklogApiKey);
      if (!incomingKey && !shouldClear && existingKey) {
        merged.integrations = {
          backlogSpaceHost: merged.integrations?.backlogSpaceHost ?? existing.integrations?.backlogSpaceHost ?? "",
          backlogApiKey: existingKey,
          githubAuthState: merged.integrations?.githubAuthState ?? existing.integrations?.githubAuthState ?? "",
        };
      }
      const existingWebhook = String(existing?.webhookUrl || "").trim();
      const incomingWebhook = String(merged?.webhookUrl || "").trim();
      const shouldClearWebhook = Boolean(merged?.clearWebhookUrl);
      if (!incomingWebhook && !shouldClearWebhook && existingWebhook) {
        merged.webhookUrl = existingWebhook;
      }
    } catch {
      // ignore corrupted existing file
    }
  }
  const normalized = validateAndNormalizeConfig(merged);
  const absConfig = path.resolve(configPath);
  const dir = path.dirname(absConfig);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(absConfig)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + "\n", {
      encoding: "utf-8",
      mode: 0o600,
    });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // best-effort on Windows
    }
    fs.renameSync(tmpPath, absConfig);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
  return normalized;
}

export function getActiveProfile(config: DeliveryConfig): ProjectProfile {
  return config.profiles.find((p) => p.id === config.activeProfileId) || config.profiles[0];
}

export function resolveProfileProjectDir(
  profile: ProjectProfile,
  fallbackDir: string,
  appId?: string,
  { strict = false }: { strict?: boolean } = {}
): string {
  const layer = String(appId || "").trim().toLowerCase();
  if (layer === "be" || layer === "backend") {
    if (profile.beCwd && fs.existsSync(profile.beCwd)) return profile.beCwd;
    if (strict && profile.beCwd) {
      throw new Error(`[BLOCKED] Backend Working Directory does not exist: '${profile.beCwd}'.`);
    }
    if (strict && resolveProfileApps(profile).some((a) => Boolean(a.cwd))) {
      throw new Error(
        `[BLOCKED] Backend Working Directory is not configured in workspace '${profile.name}'. Set Backend Working Directory in Apps & Env.`
      );
    }
    return fallbackDir;
  }
  if (layer && layer !== "fe") {
    const apps = resolveProfileApps(profile);
    const match = apps.find((a) => a.id.toLowerCase() === layer);
    if (match) {
      if (match.cwd && fs.existsSync(match.cwd)) return match.cwd;
      if (strict) {
        throw new Error(
          match.cwd
            ? `[BLOCKED] Working Directory for app '${match.id}' does not exist: '${match.cwd}'.`
            : `[BLOCKED] App '${match.id}' has no Working Directory configured. Set it in Apps & Env (refusing to fall back to another app).`
        );
      }
      return fallbackDir;
    }
    if (strict && apps.length > 0) {
      throw new Error(
        `[BLOCKED] App '${appId}' is not configured in workspace '${profile.name}' (available: ${apps.map((a) => a.id).join(", ")}).`
      );
    }
  }
  const firstAppWithCwd = resolveProfileApps(profile).find((a) => a.cwd && fs.existsSync(a.cwd));
  if (firstAppWithCwd) return firstAppWithCwd.cwd;
  if (profile.feCwd && fs.existsSync(profile.feCwd)) return profile.feCwd;
  if (profile.beCwd && fs.existsSync(profile.beCwd)) return profile.beCwd;
  return fallbackDir;
}
