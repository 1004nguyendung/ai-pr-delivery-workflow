import { applyLanguage, t } from "./i18n.js";
import {
  $,
  api,
  APP_PRESETS,
  getActiveProfile,
  selectTab,
  setDirty,
  showToast,
  state,
} from "./state.js";

let hooks = {
  onConfigUpdated: () => {},
  onTriggerAction: () => {},
  onReloadOpenSpec: () => {},
};

export function configureEnvTab(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
}

export function renderProfileDropdown() {
  const sel = $("header-profile-select");
  sel.innerHTML = "";
  for (const p of state.config.profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    opt.selected = p.id === state.config.activeProfileId;
    sel.appendChild(opt);
  }
}

export function renderAppsRegistryEditor() {
  const p = getActiveProfile();
  if (!p) return;
  const list = $("apps-registry-list");
  const fallback = $("single-fe-fallback");
  const apps = Array.isArray(p.apps) ? p.apps : [];
  list.innerHTML = "";
  fallback.hidden = apps.length > 0;
  if (apps.length === 0) return;

  apps.forEach((app, idx) => {
    const entry = document.createElement("details");
    entry.className = "app-entry disclosure";
    entry.open = idx === 0 || !app.url;

    const sum = document.createElement("summary");
    sum.className = "app-entry-head";

    const titleWrap = document.createElement("span");
    titleWrap.className = "app-entry-title";
    const idTag = document.createElement("span");
    idTag.className = "tag tag-accent mono";
    idTag.textContent = app.id;
    const nameStrong = document.createElement("strong");
    nameStrong.textContent = app.name || app.id;
    const urlSpan = document.createElement("span");
    urlSpan.className = "app-entry-url mono";
    urlSpan.textContent = app.url || "URL not set";
    titleWrap.append(idTag, nameStrong, urlSpan);

    const actions = document.createElement("span");
    actions.className = "btn-row";
    const authBtn = document.createElement("button");
    authBtn.type = "button";
    authBtn.className = "btn btn-ghost btn-xs";
    authBtn.textContent = t("env.appLogin");
    authBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (state.envDirty) {
        showToast("Save workspace changes before capturing auth for this app.", true);
        return;
      }
      selectTab($("tab-runner"));
      hooks.onTriggerAction("auth-save", { appId: app.id });
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-xs";
    delBtn.textContent = t("env.appRemove");
    delBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      p.apps.splice(idx, 1);
      setDirty(true);
      renderAppsRegistryEditor();
    });

    actions.append(authBtn, delBtn);
    sum.append(titleWrap, actions);

    const body = document.createElement("div");
    body.className = "disclosure-body";

    const buildField = ([key, labelText, inputType, placeholder]) => {
      const lbl = document.createElement("label");
      const sp = document.createElement("span");
      sp.textContent = labelText;
      const inp = document.createElement("input");
      inp.type = inputType;
      inp.value = app[key] || "";
      inp.placeholder = placeholder;
      inp.addEventListener("input", () => {
        app[key] = inp.value;
        if (key === "id") idTag.textContent = inp.value.trim() || "app";
        if (key === "name") nameStrong.textContent = inp.value.trim() || app.id;
        if (key === "url") urlSpan.textContent = inp.value.trim() || "URL not set";
        setDirty(true);
      });
      lbl.append(sp, inp);
      return lbl;
    };

    const primaryGrid = document.createElement("div");
    primaryGrid.className = "form-grid";
    const primaryFields = [
      ["name", t("env.appName"), "text", "Advertiser Portal"],
      ["url", t("env.appUrl"), "url", "http://localhost:5174"],
      ["cwd", t("env.appFolder"), "text", "/path/to/app-repo"],
    ];
    for (const f of primaryFields) primaryGrid.appendChild(buildField(f));

    const adv = document.createElement("details");
    adv.className = "disclosure mt-sm";
    const advSum = document.createElement("summary");
    advSum.textContent = t("env.advApps");
    const advGrid = document.createElement("div");
    advGrid.className = "disclosure-body form-grid";
    const advancedFields = [
      ["id", "App ID (slug)", "text", "advertiser | publisher | admin"],
      ["cmd", "Start Command (supports $PORT)", "text", "yarn dev --port $PORT --strictPort"],
      ["testCmd", "Test Command (blank = auto-detect)", "text", "yarn test"],
      ["healthUrl", "Health URL (blank = same as Frontend URL)", "url", "http://localhost:5174"],
      ["storageState", "Login Session File (auto-managed)", "text", `~/.pr-delivery-${p.id}-${app.id}.auth.json`],
      ["repo", "GitHub Repo (blank = use workspace repo)", "text", "org/app-repo"],
    ];
    for (const f of advancedFields) advGrid.appendChild(buildField(f));
    adv.append(advSum, advGrid);

    body.append(primaryGrid, adv);
    entry.append(sum, body);
    list.appendChild(entry);
  });
}

function syncLocalBeFieldsVisibility() {
  const wrap = $("local-be-fields");
  const modeSel = $("f-envMode");
  if (!wrap || !modeSel) return;
  wrap.hidden = modeSel.value !== "fullstack-local";
}

function addAppToProfile(presetKey = null) {
  const p = getActiveProfile();
  if (!p) return;
  if (!Array.isArray(p.apps)) p.apps = [];
  if (presetKey && APP_PRESETS[presetKey]) {
    const preset = APP_PRESETS[presetKey];
    if (p.apps.some((a) => a.id === preset.id)) {
      showToast(`App '${preset.id}' is already in this workspace.`, true);
      return;
    }
    p.apps.push({
      id: preset.id,
      name: preset.name,
      url: preset.url,
      healthUrl: "",
      cmd: "",
      cwd: "",
      storageState: "",
      testCmd: "",
      repo: "",
    });
  } else {
    const existingIds = new Set(p.apps.map((a) => String(a.id || "").toLowerCase()));
    let idx = p.apps.length + 1;
    while (existingIds.has(`app-${idx}`)) idx += 1;
    p.apps.push({
      id: `app-${idx}`,
      name: `App ${idx}`,
      url: `http://localhost:${5172 + idx}`,
      healthUrl: "",
      cmd: "",
      cwd: "",
      storageState: "",
      testCmd: "",
      repo: "",
    });
  }
  setDirty(true);
  renderAppsRegistryEditor();
}

export function populateEnvForm() {
  const p = getActiveProfile();
  if (!p) return;
  $("f-name").value = p.name;
  $("f-repo").value = p.repo;
  $("f-envMode").value = p.envMode;
  $("f-portPolicy").value = p.portPolicy || "strict";
  $("f-storageState").value = p.storageState;
  $("f-feUrl").value = p.feUrl;
  $("f-beUrl").value = p.beUrl;
  $("f-feHealthUrl").value = p.feHealthUrl;
  $("f-beHealthUrl").value = p.beHealthUrl;
  $("f-feCmd").value = p.feCmd;
  $("f-feCwd").value = p.feCwd;
  $("f-beCmd").value = p.beCmd;
  $("f-beCwd").value = p.beCwd;
  $("f-verifyScript").value = p.verifyScript;
  $("f-ignoreOrigins").value = p.ignoreOrigins || "";
  $("f-feTestCmd").value = p.feTestCmd || "";
  $("f-beTestCmd").value = p.beTestCmd || "";
  $("f-testCmd").value = p.testCmd || "";
  $("f-evidenceRoot").value = state.config.evidenceRoot;
  $("f-usageLogFile").value = state.config.usageLogFile;
  const whInput = $("f-webhookUrl");
  whInput.value = "";
  whInput.placeholder = state.config.webhookUrlSet
    ? "Saved securely (leave blank to keep)"
    : "https://hooks.slack.com/services/…";
  $("f-backlogSpaceHost").value = state.config.integrations?.backlogSpaceHost || "";
  $("f-githubAuthState").value = state.config.integrations?.githubAuthState || "";
  const bkInput = $("f-backlogApiKey");
  bkInput.value = "";
  bkInput.placeholder = state.config.integrations?.backlogApiKeySet
    ? "Saved securely (leave blank to keep)"
    : "Paste Backlog API key (mode 0600)";
  const repoInput = $("run-repo");
  repoInput.value = p.repo || "";
  repoInput.dataset.autoFilled = "true";
  syncLocalBeFieldsVisibility();
  renderAppsRegistryEditor();
  hooks.onConfigUpdated();
  setDirty(false);
}

function collectFormIntoConfig() {
  const p = getActiveProfile();
  p.name = $("f-name").value.trim() || "Unnamed Workspace";
  p.repo = $("f-repo").value.trim();
  p.envMode = $("f-envMode").value;
  p.portPolicy = $("f-portPolicy").value;
  p.storageState = $("f-storageState").value.trim();
  p.feUrl = $("f-feUrl").value.trim();
  p.beUrl = $("f-beUrl").value.trim();
  p.feHealthUrl = $("f-feHealthUrl").value.trim();
  p.beHealthUrl = $("f-beHealthUrl").value.trim();
  p.feCmd = $("f-feCmd").value.trim();
  p.feCwd = $("f-feCwd").value.trim();
  p.beCmd = $("f-beCmd").value.trim();
  p.beCwd = $("f-beCwd").value.trim();
  p.verifyScript = $("f-verifyScript").value.trim();
  p.ignoreOrigins = $("f-ignoreOrigins").value.trim();
  p.feTestCmd = $("f-feTestCmd").value.trim();
  p.beTestCmd = $("f-beTestCmd").value.trim();
  p.testCmd = $("f-testCmd").value.trim();
  state.config.evidenceRoot = $("f-evidenceRoot").value.trim();
  state.config.usageLogFile = $("f-usageLogFile").value.trim();
  state.config.webhookUrl = $("f-webhookUrl").value.trim();
  delete state.config.clearWebhookUrl;
  state.config.integrations = {
    ...(state.config.integrations || {}),
    backlogSpaceHost: $("f-backlogSpaceHost").value.trim(),
    backlogApiKey: $("f-backlogApiKey").value.trim(),
    githubAuthState: $("f-githubAuthState").value.trim(),
  };
  delete state.config.integrations.clearBacklogApiKey;
}

export async function loadConfig() {
  const data = await api("/api/config");
  state.config = data.config;
  const preferredLang = state.config.language === "vi" ? "vi" : "en";
  applyLanguage(preferredLang);
  $("config-path-label").textContent = data.configPath;
  renderProfileDropdown();
  populateEnvForm();
}

export async function setConsoleLanguage(lang) {
  const normalized = lang === "vi" ? "vi" : "en";
  applyLanguage(normalized);
  if (state.config) {
    state.config.language = normalized;
    renderAppsRegistryEditor();
    hooks.onConfigUpdated();
    if (!state.envDirty) {
      try {
        const data = await api("/api/config", { method: "PUT", body: JSON.stringify(state.config) });
        state.config = data.config;
      } catch (err) {
        showToast(err.message, true);
      }
    }
  }
}

async function persistConfig(msg = "Workspace settings saved.") {
  const data = await api("/api/config", { method: "PUT", body: JSON.stringify(state.config) });
  state.config = data.config;
  renderProfileDropdown();
  populateEnvForm();
  showToast(msg);
}

function buildHealthRow(name, res) {
  const row = document.createElement("div");
  row.className = "health-row";
  row.title = res.url ? `${res.url} — ${res.ok ? `HTTP ${res.status}` : res.error || "unreachable"}` : "URL not configured";

  const left = document.createElement("div");
  left.className = "health-left";
  const dot = document.createElement("span");
  dot.className = "dot " + (!res.url ? "dot-muted" : res.ok ? "dot-ok" : "dot-fail");
  const label = document.createElement("span");
  label.className = "health-name";
  label.textContent = name;
  left.append(dot, label);

  const code = document.createElement("span");
  code.className = "health-code";
  code.textContent = !res.url ? "NOT SET" : res.ok ? `UP ${res.status}` : "DOWN";
  row.append(left, code);
  return row;
}

export async function pingHealth() {
  try {
    const p = getActiveProfile();
    const payload = { profileId: state.config.activeProfileId };
    if (state.envDirty && p) {
      payload.beUrl = $("f-beUrl").value.trim();
      payload.beHealthUrl = $("f-beHealthUrl").value.trim();
      if (Array.isArray(p.apps) && p.apps.length > 0) {
        payload.apps = p.apps.map((a) => ({ id: a.id, name: a.name, url: a.url, healthUrl: a.healthUrl }));
      } else {
        payload.feUrl = $("f-feUrl").value.trim();
        payload.feHealthUrl = $("f-feHealthUrl").value.trim();
      }
    }
    const res = await api("/api/health-check", { method: "POST", body: JSON.stringify(payload) });
    const container = $("health-pills-list");
    container.innerHTML = "";
    const appList = Array.isArray(res.apps) && res.apps.length > 0 ? res.apps : [{ name: "Frontend", ...res.fe }];
    for (const app of appList) {
      container.appendChild(buildHealthRow(app.name || app.id || "Frontend", app));
    }
    container.appendChild(buildHealthRow("Backend", res.be));
  } catch (err) {
    showToast(`Health check failed: ${err.message}`, true);
  }
}

export function initEnvTab() {
  for (const btn of document.querySelectorAll("[data-add-preset]")) {
    btn.addEventListener("click", () => addAppToProfile(btn.dataset.addPreset));
  }
  $("btn-add-custom-app").addEventListener("click", () => addAppToProfile(null));
  $("f-envMode")?.addEventListener("change", syncLocalBeFieldsVisibility);
  $("btn-lang-en")?.addEventListener("click", () => setConsoleLanguage("en"));
  $("btn-lang-vi")?.addEventListener("click", () => setConsoleLanguage("vi"));

  $("btn-auto-detect")?.addEventListener("click", async () => {
    const folderInput = $("detect-folder-input");
    const note = $("detect-result-note");
    const folder = folderInput?.value.trim() || "";
    if (!folder) {
      showToast("Paste a local project folder path first.", true);
      folderInput?.focus();
      return;
    }
    try {
      const { detected } = await api("/api/detect-workspace", {
        method: "POST",
        body: JSON.stringify({ path: folder }),
      });
      const p = getActiveProfile();
      if (!p) return;

      if (detected.workspaceName && (!p.name || p.name === "Default Workspace" || p.name.startsWith("Workspace "))) {
        p.name = detected.workspaceName;
        $("f-name").value = p.name;
      }
      if (detected.repo) {
        p.repo = detected.repo;
        $("f-repo").value = p.repo;
      }
      if (Array.isArray(detected.apps) && detected.apps.length > 0) {
        p.apps = detected.apps;
      }
      if (detected.beUrl && !$("f-beUrl").value.trim()) {
        p.beUrl = detected.beUrl;
        $("f-beUrl").value = p.beUrl;
      }
      if (detected.beCwd) {
        p.beCwd = detected.beCwd;
        $("f-beCwd").value = p.beCwd;
      }
      if (detected.beCmd) {
        p.beCmd = detected.beCmd;
        $("f-beCmd").value = p.beCmd;
      }
      if (detected.beTestCmd) {
        p.beTestCmd = detected.beTestCmd;
        $("f-beTestCmd").value = p.beTestCmd;
      }
      if (detected.envMode) {
        p.envMode = detected.envMode;
        $("f-envMode").value = p.envMode;
        syncLocalBeFieldsVisibility();
      }

      renderAppsRegistryEditor();
      setDirty(true);

      if (note) {
        note.hidden = false;
        note.textContent = detected.notes.join(" · ");
      }
      showToast(
        detected.apps.length > 0
          ? `Detected ${detected.apps.length} app(s). Click Save Changes to apply.`
          : "Folder scanned. Review fields and click Save Changes."
      );
    } catch (err) {
      if (note) {
        note.hidden = false;
        note.textContent = err.message;
      }
      showToast(err.message, true);
    }
  });

  $("env-form").addEventListener("input", () => setDirty(true));
  $("env-form").addEventListener("change", () => setDirty(true));

  async function saveEnvHandler() {
    try {
      collectFormIntoConfig();
      await persistConfig("Workspace configuration saved & hot-reloaded.");
      pingHealth();
      hooks.onReloadOpenSpec();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  $("btn-save-config").addEventListener("click", saveEnvHandler);
  $("btn-save-env-float").addEventListener("click", saveEnvHandler);
  $("btn-discard-env").addEventListener("click", async () => {
    await loadConfig();
    showToast("Discarded unsaved edits.");
  });
  $("btn-ping-health").addEventListener("click", pingHealth);

  $("header-profile-select").addEventListener("change", async (e) => {
    const nextProfileId = e.target.value;
    if (state.envDirty) {
      if (!window.confirm("Discard unsaved edits and switch workspace?")) {
        e.target.value = state.config.activeProfileId;
        return;
      }
      try {
        const fresh = await api("/api/config");
        state.config = fresh.config;
      } catch (err) {
        showToast(err.message, true);
        return;
      }
    }
    try {
      state.config.activeProfileId = nextProfileId;
      state.selectedVerifyApps.clear();
      await persistConfig(`Switched workspace -> ${getActiveProfile().name}`);
      pingHealth();
      hooks.onReloadOpenSpec();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btn-clear-backlog-key").addEventListener("click", async () => {
    if (state.envDirty) {
      showToast("Save or discard pending edits before clearing saved credentials.", true);
      return;
    }
    try {
      state.config.integrations.backlogApiKey = "";
      state.config.integrations.clearBacklogApiKey = true;
      await persistConfig("Cleared Backlog API key.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btn-clear-webhook").addEventListener("click", async () => {
    if (state.envDirty) {
      showToast("Save or discard pending edits before clearing saved credentials.", true);
      return;
    }
    try {
      state.config.webhookUrl = "";
      state.config.clearWebhookUrl = true;
      await persistConfig("Cleared Slack webhook URL.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btn-new-profile").addEventListener("click", async () => {
    if (state.envDirty) {
      if (!window.confirm("Discard unsaved edits and create a new workspace?")) return;
      try {
        const fresh = await api("/api/config");
        state.config = fresh.config;
      } catch (err) {
        showToast(err.message, true);
        return;
      }
    }
    try {
      const existingIds = new Set(state.config.profiles.map((p) => p.id));
      let idx = state.config.profiles.length + 1;
      let id = `workspace-${idx}`;
      while (existingIds.has(id)) {
        idx += 1;
        id = `workspace-${idx}`;
      }
      state.config.profiles.push({
        id,
        name: `Workspace ${idx}`,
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
        feTestCmd: "",
        beTestCmd: "",
        testCmd: "",
        apps: [],
      });
      state.config.activeProfileId = id;
      state.selectedVerifyApps.clear();
      await persistConfig("Created new workspace.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $("btn-delete-profile").addEventListener("click", async () => {
    if (state.config.profiles.length <= 1) return showToast("At least one workspace must remain.", true);
    const active = getActiveProfile();
    if (!window.confirm(`Delete workspace '${active.name}'?`)) return;
    try {
      state.config.profiles = state.config.profiles.filter((p) => p.id !== active.id);
      state.config.activeProfileId = state.config.profiles[0].id;
      state.selectedVerifyApps.clear();
      await persistConfig(`Deleted workspace '${active.name}'.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}
