const APP_PRESETS = {
  advertiser: { id: "advertiser", name: "Advertiser", url: "http://localhost:5173" },
  publisher: { id: "publisher", name: "Publisher", url: "http://localhost:5174" },
  admin: { id: "admin", name: "Admin", url: "http://localhost:5175" },
};

const state = {
  config: null,
  jobs: [],
  activeJobId: null,
  eventSource: null,
  evidenceRuns: [],
  usageRows: [],
  usageSummary: null,
  openspec: null,
  envDirty: false,
  selectedVerifyApps: new Set(),
  rawLogText: "",
};

const $ = (id) => document.getElementById(id);

function fmtSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function showToast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.style.borderColor = isError ? "rgba(244,63,94,0.6)" : "rgba(99,102,241,0.55)";
  el.style.color = isError ? "#fda4af" : "#e4e4e7";
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 4400);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function setDirty(dirty) {
  state.envDirty = Boolean(dirty);
  const bar = $("unsaved-bar");
  if (bar) bar.hidden = !state.envDirty;
}

// Accessible Navigation Tabs
const tabs = [...document.querySelectorAll('[role="tab"]')];
const panels = [...document.querySelectorAll('[role="tabpanel"]')];

function selectTab(targetTab, { skipReload = false } = {}) {
  for (const t of tabs) {
    const selected = t === targetTab;
    t.setAttribute("aria-selected", String(selected));
    t.tabIndex = selected ? 0 : -1;
  }
  for (const p of panels) p.hidden = p.id !== targetTab.dataset.panel;
  if (!skipReload && targetTab.dataset.panel === "panel-evidence") loadEvidence();
  if (!skipReload && targetTab.dataset.panel === "panel-logs") loadUsageLogs();
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    const idx = tabs.indexOf(tab);
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      const next = tabs[(idx + 1) % tabs.length];
      next.focus();
      selectTab(next);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      prev.focus();
      selectTab(prev);
    }
  });
}

// Safari light-dismiss fallback for <dialog closedby="any">
const lightbox = $("lightbox-dialog");
if (!("closedBy" in HTMLDialogElement.prototype)) {
  lightbox.addEventListener("click", (event) => {
    if (event.target !== lightbox) return;
    const r = lightbox.getBoundingClientRect();
    const inside =
      r.top <= event.clientY &&
      event.clientY <= r.top + r.height &&
      r.left <= event.clientX &&
      event.clientX <= r.left + r.width;
    if (!inside) lightbox.close();
  });
}

// Config & Multi-App Helpers
function getActiveProfile() {
  if (!state.config) return null;
  return state.config.profiles.find((p) => p.id === state.config.activeProfileId) || state.config.profiles[0];
}

function getEffectiveApps(profile) {
  if (!profile) return [];
  if (Array.isArray(profile.apps) && profile.apps.length > 0) return profile.apps;
  if (profile.feUrl || profile.feCwd || profile.feCmd) {
    return [{
      id: "default",
      name: "Frontend",
      url: profile.feUrl || "",
      healthUrl: profile.feHealthUrl || "",
      cmd: profile.feCmd || "",
      cwd: profile.feCwd || "",
      storageState: profile.storageState || "",
      testCmd: profile.feTestCmd || profile.testCmd || "",
      repo: profile.repo || "",
    }];
  }
  return [];
}

function renderProfileDropdown() {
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

function renderRunnerScopeControls() {
  const p = getActiveProfile();
  if (!p) return;
  const apps = getEffectiveApps(p);

  $("badge-env-mode").textContent = p.envMode || "fe-local-be-dev";
  const policy = p.portPolicy || "strict";
  $("badge-port-policy").textContent = `port: ${policy}`;
  $("run-port-policy").value = policy;

  // Multi-app verify target chips
  const chipWrap = $("verify-apps-chips");
  chipWrap.innerHTML = "";
  const validIds = new Set(apps.map((a) => a.id));
  for (const id of [...state.selectedVerifyApps]) {
    if (!validIds.has(id)) state.selectedVerifyApps.delete(id);
  }

  if (apps.length === 0) {
    const span = document.createElement("span");
    span.className = "tag tag-neutral";
    span.textContent = "No frontend apps configured";
    chipWrap.appendChild(span);
  } else {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "app-chip";
    allBtn.setAttribute("aria-pressed", String(state.selectedVerifyApps.size === 0));
    allBtn.textContent = `All (${apps.length})`;
    allBtn.addEventListener("click", () => {
      state.selectedVerifyApps.clear();
      renderRunnerScopeControls();
    });
    chipWrap.appendChild(allBtn);

    for (const app of apps) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "app-chip";
      const active = state.selectedVerifyApps.has(app.id);
      btn.setAttribute("aria-pressed", String(active));
      btn.textContent = app.name || app.id;
      btn.title = app.url || "No URL set";
      btn.addEventListener("click", () => {
        if (state.selectedVerifyApps.has(app.id)) state.selectedVerifyApps.delete(app.id);
        else state.selectedVerifyApps.add(app.id);
        renderRunnerScopeControls();
      });
      chipWrap.appendChild(btn);
    }
  }

  // Repo target dropdown for OpenSpec / Security / Tests
  const repoSel = $("run-repo-layer");
  const prev = repoSel.value;
  repoSel.innerHTML = "";
  if (apps.length > 0) {
    for (const app of apps) {
      const opt = document.createElement("option");
      opt.value = app.id;
      opt.textContent = `${app.name || app.id} (${app.id})`;
      repoSel.appendChild(opt);
    }
  } else {
    const feOpt = document.createElement("option");
    feOpt.value = "fe";
    feOpt.textContent = "Frontend Repo";
    repoSel.appendChild(feOpt);
  }
  const beOpt = document.createElement("option");
  beOpt.value = "be";
  beOpt.textContent = "Backend Repo";
  repoSel.appendChild(beOpt);

  if (prev && [...repoSel.options].some((o) => o.value === prev)) {
    repoSel.value = prev;
  }
  syncRepoInputAndAuthButton();
}

function resolveAuthButtonTargetApp() {
  const p = getActiveProfile();
  if (!p) return null;
  const apps = getEffectiveApps(p);
  if (apps.length === 0) return null;
  const chipSelected = [...state.selectedVerifyApps][0];
  if (chipSelected) return apps.find((a) => a.id === chipSelected) || apps[0];
  const layer = selectedRepoLayer();
  if (layer && layer !== "be" && layer !== "fe") {
    return apps.find((a) => a.id === layer) || apps[0];
  }
  return apps[0];
}

function syncRepoInputAndAuthButton() {
  const p = getActiveProfile();
  if (!p) return;
  const apps = getEffectiveApps(p);
  const layer = selectedRepoLayer();
  const matchedApp = apps.find((a) => a.id === layer);
  const nextRepo = matchedApp?.repo || p.repo || "";
  const repoInput = $("run-repo");
  if (repoInput && (!repoInput.value.trim() || repoInput.dataset.autoFilled === "true")) {
    repoInput.value = nextRepo;
    repoInput.dataset.autoFilled = "true";
  }
  const authBtn = $("btn-auth-save");
  const authTarget = resolveAuthButtonTargetApp();
  if (authBtn) {
    authBtn.textContent = authTarget ? `Save Auth (${authTarget.name || authTarget.id})` : "Save App Auth";
  }
}

function renderAppsRegistryEditor() {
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
    authBtn.textContent = "Save Auth";
    authBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (state.envDirty) {
        showToast("Save workspace changes before capturing auth for this app.", true);
        return;
      }
      selectTab($("tab-runner"));
      triggerAction("auth-save", { appId: app.id });
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-xs";
    delBtn.textContent = "Remove";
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
    body.className = "disclosure-body form-grid";

    const fields = [
      ["id", "App ID (slug)", "text", "advertiser | publisher | admin"],
      ["name", "Display Name", "text", "Advertiser Portal"],
      ["url", "Frontend URL (explicit port)", "url", "http://localhost:5173"],
      ["healthUrl", "Health URL (optional)", "url", "http://localhost:5173"],
      ["cwd", "Working Directory", "text", "/path/to/app-repo"],
      ["cmd", "Start Command (supports $PORT)", "text", "yarn dev --port $PORT --strictPort"],
      ["storageState", "Auth Session (*.auth.json)", "text", `~/.pr-delivery-${app.id}.auth.json`],
      ["testCmd", "Test Command (blank = auto-detect)", "text", "yarn test"],
      ["repo", "GitHub Repo (optional override)", "text", "org/app-repo"],
    ];

    for (const [key, labelText, inputType, placeholder] of fields) {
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
      body.appendChild(lbl);
    }

    entry.append(sum, body);
    list.appendChild(entry);
  });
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
    const idx = p.apps.length + 1;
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

for (const btn of document.querySelectorAll("[data-add-preset]")) {
  btn.addEventListener("click", () => addAppToProfile(btn.dataset.addPreset));
}
$("btn-add-custom-app").addEventListener("click", () => addAppToProfile(null));

function populateEnvForm() {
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
  renderAppsRegistryEditor();
  renderRunnerScopeControls();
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

async function loadConfig() {
  const data = await api("/api/config");
  state.config = data.config;
  $("config-path-label").textContent = data.configPath;
  renderProfileDropdown();
  populateEnvForm();
}

async function persistConfig(msg = "Workspace settings saved.") {
  const data = await api("/api/config", { method: "PUT", body: JSON.stringify(state.config) });
  state.config = data.config;
  renderProfileDropdown();
  populateEnvForm();
  showToast(msg);
}

$("env-form").addEventListener("input", () => setDirty(true));
$("env-form").addEventListener("change", () => setDirty(true));

async function saveEnvHandler() {
  try {
    collectFormIntoConfig();
    await persistConfig("Workspace configuration saved & hot-reloaded.");
    pingHealth();
    loadOpenSpec();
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
    loadOpenSpec();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-clear-backlog-key").addEventListener("click", async () => {
  try {
    collectFormIntoConfig();
    state.config.integrations.backlogApiKey = "";
    state.config.integrations.clearBacklogApiKey = true;
    await persistConfig("Cleared Backlog API key.");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-clear-webhook").addEventListener("click", async () => {
  try {
    collectFormIntoConfig();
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

// OpenSpec
function selectedRepoLayer() {
  return $("run-repo-layer")?.value || "fe";
}

function renderOpenSpecSummary() {
  const box = $("openspec-summary");
  const data = state.openspec;
  if (!data) return;
  if (data.missingWorkingDir) {
    box.textContent = data.error || `App '${data.appId}' has no Working Directory configured. Set it in Apps & Env.`;
    return;
  }
  const scopeTag = data.isWorkflowSelfRepo
    ? `${data.projectDir} (workflow repo — set App / BE Working Directory in Apps & Env)`
    : data.projectDir;
  if (!data.initialized) {
    box.textContent = `${scopeTag} · No openspec/ folder. Click Init Local.`;
    return;
  }
  if (data.changes.length === 0) {
    box.textContent = `${scopeTag} · ${data.mainSpecsCount} main specs · No active changes.`;
    return;
  }
  const selectedId = $("openspec-change-select").value;
  const chosen = data.changes.find((c) => c.id === selectedId) || data.changes[0];
  box.textContent = `${scopeTag} · ${chosen.id} — Tasks ${chosen.tasks.done}/${chosen.tasks.total} (${chosen.tasks.pct}%) · ${chosen.scenariosCount} Scenarios`;
}

async function loadOpenSpec() {
  const box = $("openspec-summary");
  const sel = $("openspec-change-select");
  try {
    const data = await api(`/api/openspec?layer=${encodeURIComponent(selectedRepoLayer())}`);
    state.openspec = data;
    sel.innerHTML = "";
    if (!data.initialized) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "(not initialized)";
      sel.appendChild(opt);
      renderOpenSpecSummary();
      return;
    }
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = "All active changes";
    sel.appendChild(allOpt);
    for (const c of data.changes) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${c.id} (${c.tasks.done}/${c.tasks.total} tasks · ${c.scenariosCount} ACs)`;
      sel.appendChild(opt);
    }
    renderOpenSpecSummary();
  } catch (err) {
    box.textContent = `OpenSpec error: ${err.message}`;
  }
}

$("run-repo").addEventListener("input", (e) => {
  e.target.dataset.autoFilled = "false";
});
$("run-repo-layer").addEventListener("change", () => {
  syncRepoInputAndAuthButton();
  loadOpenSpec();
});
$("run-port-policy").addEventListener("change", (e) => {
  $("badge-port-policy").textContent = `port: ${e.target.value}`;
});
$("openspec-change-select").addEventListener("change", renderOpenSpecSummary);
$("btn-refresh-openspec").addEventListener("click", loadOpenSpec);
$("btn-run-openspec").addEventListener("click", () =>
  triggerAction("openspec-validate", { changeId: $("openspec-change-select").value, repoLayer: selectedRepoLayer() })
);
$("btn-scaffold-openspec").addEventListener("click", () => {
  const changeId = $("openspec-change-select").value;
  if (!changeId) return showToast("Select a specific OpenSpec change before scaffolding.", true);
  triggerAction("openspec-scaffold", { changeId, repoLayer: selectedRepoLayer() });
});
$("btn-init-openspec").addEventListener("click", () =>
  triggerAction("openspec-init-local", { repoLayer: selectedRepoLayer() })
);
$("btn-archive-openspec").addEventListener("click", () => {
  const changeId = $("openspec-change-select").value;
  if (!changeId) return showToast("Select a specific OpenSpec change before archiving.", true);
  const selfWarn = state.openspec?.isWorkflowSelfRepo
    ? "\n\nWARNING: Active workspace is the workflow repository itself."
    : "";
  if (!window.confirm(`Archive OpenSpec change '${changeId}' in ${state.openspec?.projectDir || "current workspace"}?${selfWarn}`)) {
    return;
  }
  triggerAction("openspec-archive", { changeId, repoLayer: selectedRepoLayer() });
});

// Multi-App Health Check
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

async function pingHealth() {
  try {
    const p = getActiveProfile();
    const payload = { profileId: state.config.activeProfileId };
    if (state.envDirty && p) {
      payload.beUrl = $("f-beUrl").value.trim();
      payload.beHealthUrl = $("f-beHealthUrl").value.trim();
      if (Array.isArray(p.apps) && p.apps.length > 0) {
        payload.apps = p.apps.map((a) => ({
          id: a.id,
          name: a.name,
          url: a.url,
          healthUrl: a.healthUrl,
        }));
      } else {
        payload.feUrl = $("f-feUrl").value.trim();
        payload.feHealthUrl = $("f-feHealthUrl").value.trim();
      }
    }
    const res = await api("/api/health-check", {
      method: "POST",
      body: JSON.stringify(payload),
    });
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
$("btn-ping-health").addEventListener("click", pingHealth);

// Terminal & SSE Runner
function renderMilestones(job) {
  const ol = $("milestone-stepper");
  ol.innerHTML = "";
  (job.milestones || []).forEach((label, idx) => {
    const li = document.createElement("li");
    li.className = "step-pill";
    if (job.status === "passed" || idx < job.completedSteps) {
      li.classList.add("step-done");
      li.textContent = `✓ ${idx + 1}. ${label}`;
    } else if (idx === job.completedSteps && job.status === "running") {
      li.classList.add("step-active");
      li.textContent = `● ${idx + 1}. ${label}`;
    } else if (idx === job.completedSteps && (job.status === "failed" || job.status === "stopped")) {
      li.classList.add("step-fail");
      li.textContent = `✗ ${idx + 1}. ${label}`;
    } else {
      li.textContent = `${idx + 1}. ${label}`;
    }
    ol.appendChild(li);
  });
}

function renderJobsList() {
  const ul = $("jobs-list");
  ul.innerHTML = "";
  $("jobs-count-badge").textContent = String(state.jobs.length);
  if (state.jobs.length === 0) {
    const li = document.createElement("li");
    li.className = "view-sub";
    li.textContent = "No runs recorded in this session.";
    ul.appendChild(li);
    return;
  }
  for (const job of state.jobs) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "job-item" + (job.id === state.activeJobId ? " active" : "");
    const title = document.createElement("span");
    title.textContent = job.label;
    const badge = document.createElement("span");
    badge.className = "tag " + (job.status === "passed" ? "tag-ok" : job.status === "running" ? "tag-accent" : "tag-fail");
    badge.textContent = job.status.toUpperCase();
    btn.append(title, badge);
    btn.addEventListener("click", () => attachToJob(job.id));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

function updateActiveJobHeader(job) {
  $("active-job-title").textContent = job.label;
  $("active-job-meta").textContent = `Run ${job.id} · ${job.status.toUpperCase()} · ${job.phase} (${job.completedSteps}/${job.totalSteps})`;
  $("btn-stop-job").disabled = job.status !== "running";
  renderMilestones(job);
  const evBtn = $("btn-open-job-evidence");
  evBtn.hidden = !(job.evidenceRunId && job.status !== "running");
  evBtn.dataset.runId = job.evidenceRunId || "";
}

function classifyLogLine(entry) {
  const txt = entry.line || "";
  if (entry.stream === "meta" || txt.startsWith("$ ")) return "log-muted";
  if (entry.stream === "stderr" || /\[(?:FAIL|ALERT|BLOCKED|ERROR)\]/.test(txt)) return "log-err";
  if (/\[(?:PASS|ENV OK|OK)\]/.test(txt)) return "log-pass";
  if (/\[WARN\]/.test(txt)) return "log-warn";
  if (/\[(?:PHASE|CAPTURE)\]/.test(txt)) return "log-phase";
  return "";
}

function appendLogLine(entry) {
  const box = $("terminal-output");
  const row = document.createElement("div");
  const cls = classifyLogLine(entry);
  row.className = cls ? `log-line ${cls}` : "log-line";
  const ts = document.createElement("span");
  ts.className = "log-ts";
  ts.textContent = entry.ts;
  const text = document.createTextNode(`${entry.stream === "stderr" ? "[ERR] " : ""}${entry.line}`);
  row.append(ts, text);
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
  state.rawLogText += `[${entry.ts}] ${entry.line}\n`;
}

function attachToJob(jobId) {
  state.activeJobId = jobId;
  renderJobsList();
  if (state.eventSource) { state.eventSource.close(); state.eventSource = null; }
  let currentJob = null;
  const es = new EventSource(`/api/jobs/${jobId}/stream`);
  state.eventSource = es;

  es.addEventListener("snapshot", (e) => {
    currentJob = JSON.parse(e.data);
    updateActiveJobHeader(currentJob);
    $("terminal-output").innerHTML = "";
    state.rawLogText = "";
    for (const entry of currentJob.logs) appendLogLine(entry);
  });

  es.addEventListener("log", (e) => {
    const { entry, phase, completedSteps } = JSON.parse(e.data);
    appendLogLine(entry);
    if (currentJob) {
      currentJob.phase = phase;
      currentJob.completedSteps = completedSteps;
      updateActiveJobHeader(currentJob);
    }
  });

  es.addEventListener("done", async (e) => {
    currentJob = JSON.parse(e.data);
    updateActiveJobHeader(currentJob);
    es.close();
    state.eventSource = null;
    await refreshJobs();
    if (currentJob.evidenceRunId && currentJob.status === "passed") {
      showToast("Verification passed. Open Visual Board to inspect recordings and AC proofs.");
    }
    if (currentJob.action === "openspec-init-local" || currentJob.action === "openspec-archive") {
      loadOpenSpec();
    }
    if ((currentJob.action === "auth-save" || currentJob.action === "openspec-scaffold") && currentJob.status === "passed") {
      if (state.envDirty) {
        showToast(
          currentJob.action === "auth-save"
            ? "Saved auth session on disk. Save or discard your pending Apps & Env edits to sync."
            : "Scaffolded verify script on disk. Save or discard your pending Apps & Env edits to sync."
        );
      } else {
        await loadConfig();
        showToast(
          currentJob.action === "auth-save"
            ? "Saved auth session & synced path into workspace settings."
            : "Scaffolded verify script & bound to workspace. Bind real locators & captureAC() before running."
        );
      }
    }
    if (currentJob.action === "evidence-upload" && currentJob.status === "passed") {
      showToast("Evidence published successfully.");
      loadEvidence();
    }
  });

  es.onerror = () => {
    es.close();
    if (state.eventSource === es) state.eventSource = null;
    refreshJobs().catch(() => {});
  };
}

async function refreshJobs() {
  const data = await api("/api/jobs");
  state.jobs = data.jobs;
  renderJobsList();
}

async function triggerAction(action, params = {}) {
  try {
    const data = await api("/api/jobs/run", {
      method: "POST",
      body: JSON.stringify({ action, profileId: state.config.activeProfileId, params }),
    });
    await refreshJobs();
    attachToJob(data.job.id);
  } catch (err) {
    showToast(err.message, true);
  }
}

$("btn-copy-logs").addEventListener("click", async () => {
  if (!state.rawLogText) return;
  try {
    await navigator.clipboard.writeText(state.rawLogText);
    showToast("Copied terminal output.");
  } catch {
    showToast("Clipboard unavailable.", true);
  }
});

$("btn-run-ticket").addEventListener("click", () =>
  triggerAction("ticket-fetch", {
    ticket: $("run-ticket").value.trim(),
    downloadAttachments: $("run-ticket-attachments").checked,
  })
);
$("btn-post-ticket-comment").addEventListener("click", () => {
  const ticket = $("run-ticket").value.trim();
  const comment = $("run-ticket-comment").value.trim();
  if (!ticket) return showToast("Enter a Backlog ticket URL or KEY first.", true);
  if (!comment) return showToast("Enter a comment before posting.", true);
  triggerAction("ticket-fetch", { ticket, comment });
});
$("btn-run-intake").addEventListener("click", () =>
  triggerAction("pr-intake", {
    repo: $("run-repo").value.trim(),
    prNumber: $("run-pr").value.trim(),
    strict: $("run-strict").checked,
    repoLayer: selectedRepoLayer(),
  })
);
$("btn-run-reply").addEventListener("click", () => {
  const threadId = $("run-reply-thread-id").value.trim();
  const body = $("run-reply-body").value.trim();
  if (!threadId) return showToast("Enter a GitHub review thread ID (PRRT_…).", true);
  if (!body) return showToast("Enter a reply body before posting.", true);
  let hostname = "";
  const rawRepo = $("run-repo").value.trim();
  if (/^https?:\/\//i.test(rawRepo)) {
    try {
      const h = new URL(rawRepo).hostname.toLowerCase();
      if (h !== "github.com") hostname = h;
    } catch {}
  }
  triggerAction("pr-reply", {
    threadId,
    body,
    resolve: $("run-reply-resolve").checked,
    ...(hostname ? { hostname } : {}),
  });
});
$("btn-run-verify").addEventListener("click", () =>
  triggerAction("visual-verify-run", {
    apps: [...state.selectedVerifyApps],
    portPolicy: $("run-port-policy").value,
    allowForeignPort: $("run-allow-foreign-port").checked,
    headed: $("run-headed").checked,
    requireApiCalls: $("run-require-api").checked,
    allow5xx: $("run-allow-5xx").checked,
    allowFailedAc: $("run-allow-failed-ac").checked,
    autoLogTask: $("run-auto-log-task").value.trim(),
  })
);
$("btn-run-demo").addEventListener("click", () => triggerAction("visual-verify-demo", {}));
$("btn-auth-save").addEventListener("click", () => {
  const target = resolveAuthButtonTargetApp();
  triggerAction("auth-save", target && target.id !== "default" ? { appId: target.id } : {});
});
$("btn-auth-save-github").addEventListener("click", () => triggerAction("auth-save", { target: "github" }));
$("btn-run-sec").addEventListener("click", () =>
  triggerAction("security-scan", {
    staged: false,
    repoLayer: selectedRepoLayer(),
    autoLogTask: $("run-auto-log-task").value.trim(),
  })
);
$("btn-run-sec-staged").addEventListener("click", () =>
  triggerAction("security-scan", {
    staged: true,
    repoLayer: selectedRepoLayer(),
    autoLogTask: $("run-auto-log-task").value.trim(),
  })
);
$("btn-run-tests").addEventListener("click", () => triggerAction("run-tests", { repoLayer: selectedRepoLayer() }));
$("btn-stop-job").addEventListener("click", async () => {
  if (!state.activeJobId) return;
  try {
    await api(`/api/jobs/${state.activeJobId}/stop`, { method: "POST" });
    showToast("Stop signal sent.");
  } catch (err) {
    showToast(err.message, true);
  }
});
$("btn-open-job-evidence").addEventListener("click", async (e) => {
  const runId = e.currentTarget.dataset.runId;
  selectTab($("tab-evidence"), { skipReload: true });
  await loadEvidence(runId);
});

// Visual Evidence Board
function seekVideoTo(seconds) {
  const video = $("evidence-video");
  if (!video || video.hidden) return;
  const target = Math.max(0, Number(seconds) || 0);
  const doSeek = () => {
    try { video.currentTime = target; } catch {}
    video.play().catch(() => {});
  };
  if (video.readyState >= 1) doSeek();
  else video.addEventListener("loadedmetadata", doSeek, { once: true });
}

function buildCapturesList(run) {
  if (run.meta?.captures?.length) return run.meta.captures;
  return run.screenshots.map((f) => ({
    acId: f.replace(/\.(png|jpe?g|webp|gif)$/i, ""),
    caption: `Captured artifact (${f})`,
    passed: true,
    relativePath: f,
    videoTimeSec: null,
  }));
}

function renderBeforeAfterCompare(primaryRun, compareRunId) {
  const panel = $("evidence-compare-panel");
  if (!panel) return;
  if (!compareRunId || compareRunId === primaryRun.runId) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  const other = state.evidenceRuns.find((r) => r.runId === compareRunId);
  if (!other) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  panel.hidden = false;
  panel.innerHTML = "";

  const head = document.createElement("div");
  head.className = "card-head";
  const h2 = document.createElement("h2");
  h2.textContent = `Before / After Comparison: ${other.runId} ↔ ${primaryRun.runId}`;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-ghost btn-xs";
  closeBtn.textContent = "Close Compare";
  closeBtn.addEventListener("click", () => {
    $("evidence-compare-select").value = "";
    renderBeforeAfterCompare(primaryRun, "");
  });
  head.append(h2, closeBtn);
  panel.appendChild(head);

  const leftCaps = buildCapturesList(other);
  const rightCaps = buildCapturesList(primaryRun);
  const acIds = [...new Set([...leftCaps.map((c) => c.acId), ...rightCaps.map((c) => c.acId)])];

  for (const acId of acIds) {
    const lCap = leftCaps.find((c) => c.acId === acId);
    const rCap = rightCaps.find((c) => c.acId === acId);
    const grid = document.createElement("div");
    grid.className = "compare-grid";

    for (const [label, runObj, cap] of [
      [`Compare (${other.runId})`, other, lCap],
      [`Current (${primaryRun.runId})`, primaryRun, rCap],
    ]) {
      const col = document.createElement("div");
      col.className = "compare-col";
      const bar = document.createElement("div");
      bar.className = "ac-card-head";
      const title = document.createElement("strong");
      title.style.fontSize = "0.8rem";
      title.textContent = `${acId} · ${label}`;
      const badge = document.createElement("span");
      badge.className = "tag " + (!cap ? "tag-neutral" : cap.passed ? "tag-ok" : "tag-fail");
      badge.textContent = !cap ? "MISSING" : cap.passed ? "PASS" : "FAIL";
      bar.append(title, badge);
      col.appendChild(bar);

      if (cap && cap.relativePath) {
        const imgUrl = `/api/evidence-file?run=${encodeURIComponent(runObj.runId)}&file=${encodeURIComponent(cap.relativePath)}`;
        const p = document.createElement("p");
        p.className = "view-sub";
        p.style.margin = "0";
        p.textContent = cap.caption;
        const imgBtn = document.createElement("button");
        imgBtn.type = "button";
        imgBtn.className = "ac-card-img-btn";
        const img = document.createElement("img");
        img.src = imgUrl;
        img.alt = `${label} ${acId}`;
        img.loading = "lazy";
        imgBtn.appendChild(img);
        imgBtn.addEventListener("click", () => {
          $("lightbox-title").textContent = `${acId} (${label}) — ${cap.passed ? "PASS" : "FAIL"}`;
          $("lightbox-caption").textContent = cap.caption;
          $("lightbox-img").src = imgUrl;
          lightbox.showModal();
        });
        col.append(p, imgBtn);
      } else {
        const empty = document.createElement("p");
        empty.className = "view-sub";
        empty.textContent = "No capture for this AC in this run.";
        col.appendChild(empty);
      }
      grid.appendChild(col);
    }
    panel.appendChild(grid);
  }
}

function renderSelectedEvidence(runId) {
  const run = state.evidenceRuns.find((r) => r.runId === runId) || state.evidenceRuns[0];
  if (!run) {
    $("evidence-empty").hidden = false;
    $("evidence-content").hidden = true;
    return;
  }
  $("evidence-empty").hidden = true;
  $("evidence-content").hidden = false;

  const captures = buildCapturesList(run);
  const passedCount = captures.filter((c) => c.passed).length;
  $("evidence-run-title").textContent = run.meta?.title || `Visual Evidence — ${run.runId}`;
  $("ac-pass-pill").textContent = `${passedCount} / ${captures.length} PASS`;
  $("ac-pass-pill").className = "tag tabular " + (passedCount === captures.length ? "tag-ok" : "tag-fail");
  $("video-duration-pill").textContent = run.meta?.durationSec ? `${run.meta.durationSec}s` : "Recorded";

  const banner = $("env-proof-banner");
  banner.innerHTML = "";
  const env = run.networkProof?.environment;
  const audit = run.networkProof?.audit;
  if (env) {
    const appEntries = Object.values(env.apps || {});
    const feItems =
      appEntries.length > 1
        ? appEntries.map((a) => [`${a.id}: ${a.url}`, "tag-neutral"])
        : [[`FE: ${env.feUrl}`, "tag-neutral"]];
    const items = [
      [`Mode: ${env.envMode}`, "tag-neutral"],
      ...(env.portPolicy ? [[`Port: ${env.portPolicy}`, "tag-neutral"]] : []),
      ...feItems,
      [`BE: ${env.beUrl}`, "tag-neutral"],
      [`API Calls: ${audit?.totalApiCalls ?? 0}`, "tag-accent"],
      [`Origin: ${audit?.originValid ? "VERIFIED" : "MISMATCH"}`, audit?.originValid ? "tag-ok" : "tag-fail"],
    ];
    for (const [txt, cls] of items) {
      const span = document.createElement("span");
      span.className = `tag ${cls}`;
      span.textContent = txt;
      banner.appendChild(span);
    }
  } else {
    const span = document.createElement("span");
    span.className = "tag tag-neutral";
    span.textContent = `Run: ${run.runId}`;
    banner.appendChild(span);
  }

  const video = $("evidence-video");
  if (run.video) {
    if (captures[0]?.relativePath) {
      video.poster = `/api/evidence-file?run=${encodeURIComponent(run.runId)}&file=${encodeURIComponent(captures[0].relativePath)}`;
    } else {
      video.removeAttribute("poster");
    }
    video.src = `/api/evidence-file?run=${encodeURIComponent(run.runId)}&file=${encodeURIComponent(run.video)}`;
    video.hidden = false;
  } else {
    video.removeAttribute("src");
    video.hidden = true;
  }

  const tl = $("cue-timeline");
  tl.innerHTML = "";
  const cues = run.meta?.cues || [];
  if (cues.length === 0) {
    const li = document.createElement("li");
    li.className = "view-sub";
    li.textContent = "No subtitle timeline cues recorded.";
    tl.appendChild(li);
  } else {
    for (const cue of cues) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cue-btn";
      const tm = document.createElement("span");
      tm.className = "cue-time tabular";
      tm.textContent = fmtSec(cue.startSec);
      const tx = document.createElement("span");
      tx.textContent = cue.text;
      btn.append(tm, tx);
      btn.addEventListener("click", () => seekVideoTo(cue.startSec));
      li.appendChild(btn);
      tl.appendChild(li);
    }
  }

  const cards = $("ac-cards-list");
  cards.innerHTML = "";
  for (const cap of captures) {
    const imgUrl = `/api/evidence-file?run=${encodeURIComponent(run.runId)}&file=${encodeURIComponent(cap.relativePath)}`;
    const card = document.createElement("article");
    card.className = "ac-card";

    const head = document.createElement("div");
    head.className = "ac-card-head";

    const badges = document.createElement("div");
    badges.className = "ac-card-badges";
    const idPill = document.createElement("span");
    idPill.className = "tag tag-accent mono";
    idPill.textContent = cap.acId;
    const stPill = document.createElement("span");
    stPill.className = "tag " + (cap.passed ? "tag-ok" : "tag-fail");
    stPill.textContent = cap.passed ? "PASS" : "FAIL";
    badges.append(idPill, stPill);

    const actions = document.createElement("div");
    actions.className = "btn-row";
    if (cap.videoTimeSec !== null && cap.videoTimeSec !== undefined && run.video) {
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "btn btn-ghost btn-xs tabular";
      jumpBtn.textContent = `Jump ${fmtSec(cap.videoTimeSec)}`;
      jumpBtn.addEventListener("click", () => seekVideoTo(cap.videoTimeSec));
      actions.appendChild(jumpBtn);
    }
    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "btn btn-secondary btn-xs";
    zoomBtn.textContent = "Zoom";
    const openZoom = () => {
      $("lightbox-title").textContent = `${cap.acId} — ${cap.passed ? "PASS" : "FAIL"}`;
      $("lightbox-caption").textContent = cap.caption;
      $("lightbox-img").src = imgUrl;
      lightbox.showModal();
    };
    zoomBtn.addEventListener("click", openZoom);
    actions.appendChild(zoomBtn);
    head.append(badges, actions);

    const desc = document.createElement("p");
    desc.className = "ac-card-caption";
    desc.textContent = cap.caption;

    const imgBtn = document.createElement("button");
    imgBtn.type = "button";
    imgBtn.className = "ac-card-img-btn";
    const img = document.createElement("img");
    img.src = imgUrl;
    img.alt = `${cap.acId}: ${cap.caption}`;
    img.loading = "lazy";
    imgBtn.appendChild(img);
    imgBtn.addEventListener("click", openZoom);

    card.append(head, desc, imgBtn);
    cards.appendChild(card);
  }

  const ntbody = $("network-tbody");
  ntbody.innerHTML = "";
  const calls = run.networkProof?.apiCalls || [];
  if (calls.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "view-sub";
    td.textContent = "No live API calls recorded.";
    tr.appendChild(td);
    ntbody.appendChild(tr);
  } else {
    for (const c of calls) {
      const tr = document.createElement("tr");
      for (const val of [c.method, c.origin, c.pathname, String(c.status)]) {
        const td = document.createElement("td");
        td.className = "mono";
        td.textContent = val;
        tr.appendChild(td);
      }
      ntbody.appendChild(tr);
    }
  }
  $("evidence-md-preview").textContent = run.evidenceTableMd || "(No evidence-table.md)";
  renderBeforeAfterCompare(run, $("evidence-compare-select").value);
}

async function loadEvidence(preferredRunId = null) {
  try {
    const data = await api("/api/evidence");
    state.evidenceRuns = data.runs;
    const sel = $("evidence-run-select");
    const cmpSel = $("evidence-compare-select");
    const prevCompare = cmpSel.value;
    sel.innerHTML = "";
    cmpSel.innerHTML = "";
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "Compare: Off";
    cmpSel.appendChild(noneOpt);
    for (const r of state.evidenceRuns) {
      const n = r.meta?.captures?.length ?? r.screenshots.length;
      const label = `${r.runId} (${n} ACs${r.video ? " + video" : ""})`;
      const opt = document.createElement("option");
      opt.value = r.runId;
      opt.textContent = label;
      sel.appendChild(opt);
      const cmpOpt = document.createElement("option");
      cmpOpt.value = r.runId;
      cmpOpt.textContent = `Compare: ${label}`;
      cmpSel.appendChild(cmpOpt);
    }
    const chosen = preferredRunId || state.evidenceRuns[0]?.runId;
    if (chosen) sel.value = chosen;
    if (prevCompare && state.evidenceRuns.some((r) => r.runId === prevCompare)) {
      cmpSel.value = prevCompare;
    }
    renderSelectedEvidence(chosen);
  } catch (err) {
    showToast(`Failed to load evidence: ${err.message}`, true);
  }
}

$("evidence-run-select").addEventListener("change", (e) => renderSelectedEvidence(e.target.value));
$("evidence-compare-select").addEventListener("change", () => renderSelectedEvidence($("evidence-run-select").value));
$("btn-refresh-evidence").addEventListener("click", () => loadEvidence($("evidence-run-select").value));
$("btn-copy-table").addEventListener("click", async () => {
  const md = $("evidence-md-preview").textContent;
  if (!md) return;
  try {
    await navigator.clipboard.writeText(md);
    showToast("Copied evidence-table.md.");
  } catch {
    showToast("Copy from preview box below.", true);
  }
});
$("btn-open-evidence-folder").addEventListener("click", async () => {
  const runId = $("evidence-run-select").value;
  if (!runId) return showToast("No evidence run selected.", true);
  try {
    const res = await api("/api/evidence/open", { method: "POST", body: JSON.stringify({ runId }) });
    showToast(`Opened: ${res.dir}`);
  } catch (err) {
    showToast(err.message, true);
  }
});
$("btn-delete-evidence").addEventListener("click", async () => {
  const runId = $("evidence-run-select").value;
  if (!runId) return showToast("No evidence run selected.", true);
  if (!window.confirm(`Delete local evidence run '${runId}' permanently?`)) return;
  try {
    await api("/api/evidence", { method: "DELETE", body: JSON.stringify({ runId }) });
    showToast(`Deleted local evidence run '${runId}'.`);
    await loadEvidence();
  } catch (err) {
    showToast(err.message, true);
  }
});
$("btn-upload-fill-runner").addEventListener("click", () => {
  const runnerTicket = $("run-ticket").value.trim();
  const runRepo = $("run-repo").value.trim();
  const runPrNum = $("run-pr").value.trim();
  const runnerPr = /^https?:\/\/.+\/pull\/\d+/i.test(runRepo)
    ? runRepo
    : runRepo && runPrNum
      ? `${runRepo}#${runPrNum}`
      : "";
  if (!runnerTicket && !runnerPr) return showToast("No ticket or PR filled in Workspace yet.", true);
  if (runnerTicket) $("upload-ticket").value = runnerTicket;
  if (runnerPr) $("upload-pr").value = runnerPr;
  showToast("Copied Ticket / PR from Workspace.");
});
$("btn-upload-evidence").addEventListener("click", async () => {
  const runId = $("evidence-run-select").value;
  if (!runId) return showToast("No evidence run selected.", true);
  const ticket = $("upload-ticket").value.trim();
  const pr = $("upload-pr").value.trim();
  if (!ticket && !pr) return showToast("Enter a Backlog ticket and/or GitHub PR URL first.", true);
  const maxFileMbRaw = $("upload-max-mb").value.trim();
  const maxFileMb = maxFileMbRaw ? Number(maxFileMbRaw) : undefined;
  selectTab($("tab-runner"));
  await triggerAction("evidence-upload", {
    runId,
    ticket,
    pr,
    ...(Number.isFinite(maxFileMb) && maxFileMb > 0 ? { maxFileMb } : {}),
    updatePrBody: $("upload-pr-body").checked,
    headed: $("upload-headed").checked,
    cleanup: $("upload-cleanup").checked,
  });
});

// Delivery Metrics
function renderUsageRows(filterText = "") {
  const tbody = $("usage-tbody");
  tbody.innerHTML = "";
  const q = filterText.trim().toLowerCase();
  const filtered = q
    ? state.usageRows.filter((r) => [r.timestamp, r.task, r.type, r.mode, r.status, r.notes].join(" ").toLowerCase().includes(q))
    : state.usageRows;
  if (filtered.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 9;
    td.className = "view-sub";
    td.textContent = "No matching delivery log entries.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  for (const r of filtered) {
    const tr = document.createElement("tr");
    [r.timestamp, r.task, r.type, r.mode, `${r.baselineMin}m`, `${r.actualMin}m`, r.autoSteps, r.status, r.notes].forEach((v, idx) => {
      const td = document.createElement("td");
      if (idx === 7) {
        const pill = document.createElement("span");
        pill.className = "tag " + (v === "PASS" ? "tag-ok" : "tag-fail");
        pill.textContent = v;
        td.appendChild(pill);
      } else {
        if (idx === 0 || idx === 4 || idx === 5 || idx === 6) td.className = "tabular";
        td.textContent = v;
      }
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
}

async function loadUsageLogs() {
  try {
    const data = await api("/api/logs");
    $("usage-log-path").textContent = data.logFile;
    $("kpi-runs").textContent = String(data.summary.totalRuns);
    $("kpi-pass").textContent = `${data.summary.passRatePct}%`;
    $("kpi-saved").textContent = `${data.summary.totalTimeSavedMin} min (${data.summary.timeSavedPct}%)`;
    $("kpi-auto").textContent = `${data.summary.avgAutomationPct}%`;
    state.usageRows = data.rows;
    state.usageSummary = data.summary;
    renderUsageRows($("log-filter").value);
  } catch (err) {
    showToast(`Failed to load metrics: ${err.message}`, true);
  }
}

$("log-filter").addEventListener("input", (e) => renderUsageRows(e.target.value));
$("btn-refresh-logs").addEventListener("click", loadUsageLogs);
$("btn-copy-log-summary").addEventListener("click", async () => {
  const s = state.usageSummary;
  if (!s) return showToast("No summary loaded yet.", true);
  const md = [
    "### PR Delivery — KPI Summary",
    `- **Total Runs:** ${s.totalRuns} (PASS: ${s.passRuns}, FAIL: ${s.failRuns}, Pass Rate: ${s.passRatePct}%)`,
    `- **Avg Duration:** ${s.avgBaselineMin} min baseline -> ${s.avgActualMin} min actual`,
    `- **Total Time Saved:** ${s.totalTimeSavedMin} min (${s.timeSavedPct}%)`,
    `- **Avg Automation:** ${s.avgAutomationPct}%`,
  ].join("\n");
  try {
    await navigator.clipboard.writeText(md);
    showToast("Copied KPI summary Markdown.");
  } catch {
    showToast("Clipboard unavailable.", true);
  }
});
$("log-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/logs", {
      method: "POST",
      body: JSON.stringify({
        task: $("l-task").value.trim(),
        type: $("l-type").value,
        mode: $("l-mode").value.trim() || "full",
        status: $("l-status").value,
        baselineMin: Number($("l-baseline").value || 0),
        durationMin: Number($("l-duration").value || 0),
        stepsAuto: Number($("l-steps").value || 9),
        note: $("l-note").value.trim(),
      }),
    });
    $("l-task").value = "";
    $("l-note").value = "";
    showToast("Appended delivery log entry.");
    await loadUsageLogs();
  } catch (err) {
    showToast(err.message, true);
  }
});

(async function boot() {
  try {
    await loadConfig();
    await Promise.all([refreshJobs(), loadOpenSpec()]);
    pingHealth();
  } catch (err) {
    showToast(`Console init error: ${err.message}`, true);
  }
})();
