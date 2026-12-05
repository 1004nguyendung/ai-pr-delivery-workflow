/**
 * Local hot-reloadable configuration store (~/.pr-delivery-config.json, mode 0600).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VALID_ENV_MODES } from "../env-orchestrator.mjs";
import { defaultUsageLogPath } from "../usage-log.mjs";

export function defaultConfigPath() {
  return process.env.PR_DELIVERY_CONFIG_FILE || path.join(os.homedir(), ".pr-delivery-config.json");
}

export function defaultEvidenceRoot() {
  return process.env.PR_DELIVERY_EVIDENCE_ROOT || path.join(os.tmpdir(), "pr-delivery-evidence");
}

export function createDefaultConfig() {
  return {
    version: 1,
    activeProfileId: "default",
    evidenceRoot: defaultEvidenceRoot(),
    usageLogFile: defaultUsageLogPath(),
    webhookUrl: "",
    integrations: {
      backlogSpaceHost: "",
      backlogApiKey: "",
    },
    profiles: [
      {
        id: "default",
        name: "Default Project",
        repo: "",
        envMode: "fe-local-be-dev",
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
      },
    ],
  };
}

export function sanitizeProfile(raw, idx = 0) {
  const id = String(raw?.id || `profile-${idx + 1}`)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 48);
  const envMode = VALID_ENV_MODES.includes(raw?.envMode) ? raw.envMode : "fe-local-be-dev";
  return {
    id: id || `profile-${idx + 1}`,
    name: String(raw?.name || "Unnamed Profile").trim().slice(0, 80),
    repo: String(raw?.repo || "").trim(),
    envMode,
    feUrl: String(raw?.feUrl || "").trim(),
    beUrl: String(raw?.beUrl || "").trim(),
    feHealthUrl: String(raw?.feHealthUrl || "").trim(),
    beHealthUrl: String(raw?.beHealthUrl || "").trim(),
    feCmd: String(raw?.feCmd || "").trim(),
    feCwd: String(raw?.feCwd || "").trim(),
    beCmd: String(raw?.beCmd || "").trim(),
    beCwd: String(raw?.beCwd || "").trim(),
    verifyScript: String(raw?.verifyScript || "").trim(),
    storageState: String(raw?.storageState || "").trim(),
  };
}

export function validateAndNormalizeConfig(raw) {
  const fallback = createDefaultConfig();
  const input = Array.isArray(raw?.profiles) && raw.profiles.length > 0 ? raw.profiles : fallback.profiles;
  const seen = new Set();
  const profiles = [];
  for (let i = 0; i < input.length; i++) {
    const p = sanitizeProfile(input[i], i);
    if (seen.has(p.id)) p.id = `${p.id}-${i + 1}`;
    seen.add(p.id);
    profiles.push(p);
  }
  const activeProfileId = seen.has(raw?.activeProfileId) ? raw.activeProfileId : profiles[0].id;
  return {
    version: 1,
    activeProfileId,
    evidenceRoot: String(raw?.evidenceRoot || fallback.evidenceRoot).trim(),
    usageLogFile: String(raw?.usageLogFile || fallback.usageLogFile).trim(),
    webhookUrl: String(raw?.webhookUrl || "").trim(),
    integrations: {
      backlogSpaceHost: String(raw?.integrations?.backlogSpaceHost || "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/.*$/, ""),
      backlogApiKey: String(raw?.integrations?.backlogApiKey || "").trim(),
    },
    profiles,
    updatedAt: new Date().toISOString(),
  };
}

export function redactConfigForClient(cfg) {
  const clone = structuredClone(cfg);
  const hasKey = Boolean(clone?.integrations?.backlogApiKey);
  clone.integrations = {
    backlogSpaceHost: clone?.integrations?.backlogSpaceHost || "",
    backlogApiKey: "",
    backlogApiKeySet: hasKey,
  };
  return clone;
}

export function loadConfig(configPath = defaultConfigPath()) {
  if (!fs.existsSync(configPath)) {
    const initial = createDefaultConfig();
    saveConfig(initial, configPath);
    return initial;
  }
  try {
    return validateAndNormalizeConfig(JSON.parse(fs.readFileSync(configPath, "utf-8")));
  } catch {
    return createDefaultConfig();
  }
}

export function saveConfig(nextRaw, configPath = defaultConfigPath()) {
  const merged = structuredClone(nextRaw || {});
  if (fs.existsSync(configPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      const existingKey = String(existing?.integrations?.backlogApiKey || "").trim();
      const incomingKey = String(merged?.integrations?.backlogApiKey || "").trim();
      const shouldClear = Boolean(merged?.integrations?.clearBacklogApiKey);
      if (!incomingKey && !shouldClear && existingKey) {
        merged.integrations = { ...(merged.integrations || {}), backlogApiKey: existingKey };
      }
    } catch {
      // ignore corrupted existing file
    }
  }
  const normalized = validateAndNormalizeConfig(merged);
  fs.mkdirSync(path.dirname(path.resolve(configPath)), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(normalized, null, 2) + "\n", {
    encoding: "utf-8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // best-effort
  }
  return normalized;
}

export function getActiveProfile(config) {
  return config.profiles.find((p) => p.id === config.activeProfileId) || config.profiles[0];
}
