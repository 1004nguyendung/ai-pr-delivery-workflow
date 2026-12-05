const state = {
  config: null,
  jobs: [],
  activeJobId: null,
  eventSource: null,
  evidenceRuns: [],
  usageRows: [],
};

const $ = (id) => document.getElementById(id);

function showToast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.style.borderColor = isError ? "rgba(225,29,72,0.55)" : "rgba(56,189,248,0.4)";
  el.style.color = isError ? "#fda4af" : "#bae6fd";
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 4200);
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

// Accessible Tabs
const tabs = [...document.querySelectorAll('[role="tab"]')];
const panels = [...document.querySelectorAll('[role="tabpanel"]')];

function selectTab(targetTab) {
  for (const t of tabs) {
    const selected = t === targetTab;
    t.setAttribute("aria-selected", String(selected));
    t.tabIndex = selected ? 0 : -1;
  }
  for (const p of panels) p.hidden = p.id !== targetTab.dataset.panel;
  if (targetTab.dataset.panel === "panel-evidence") loadEvidence();
  if (targetTab.dataset.panel === "panel-logs") loadUsageLogs();
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    const idx = tabs.indexOf(tab);
    if (e.key === "ArrowRight") {
      const next = tabs[(idx + 1) % tabs.length];
      next.focus();
      selectTab(next);
    } else if (e.key === "ArrowLeft") {
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      prev.focus();
      selectTab(prev);
    }
  });
}

// Safari light-dismiss fallback for <dialog closedby="any">
const lightbox = $("lightbox-dialog");
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e) => {
    const r = lightbox.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  lightbox.addEventListener("pointerdown", (e) => { downOutside = outside(e); });
  lightbox.addEventListener("pointerup", (e) => { if (downOutside && outside(e)) lightbox.close(); });
}

// Config & Realtime Env
function getActiveProfile() {
  if (!state.config) return null;
  return state.config.profiles.find((p) => p.id === state.config.activeProfileId) || state.config.profiles[0];
}

function renderProfileDropdown() {
  const sel = $("header-profile-select");
  sel.innerHTML = "";
  for (const p of state.config.profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.envMode})`;
    opt.selected = p.id === state.config.activeProfileId;
    sel.appendChild(opt);
  }
}

function populateEnvForm() {
  const p = getActiveProfile();
  if (!p) return;
  $("f-name").value = p.name;
  $("f-repo").value = p.repo;
  $("f-envMode").value = p.envMode;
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
  $("f-evidenceRoot").value = state.config.evidenceRoot;
  $("f-usageLogFile").value = state.config.usageLogFile;
  $("f-webhookUrl").value = state.config.webhookUrl;
  if (!$("run-repo").value && p.repo) $("run-repo").value = p.repo;
}

function collectFormIntoConfig() {
  const p = getActiveProfile();
  p.name = $("f-name").value.trim() || "Unnamed Profile";
  p.repo = $("f-repo").value.trim();
  p.envMode = $("f-envMode").value;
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
  state.config.evidenceRoot = $("f-evidenceRoot").value.trim();
  state.config.usageLogFile = $("f-usageLogFile").value.trim();
  state.config.webhookUrl = $("f-webhookUrl").value.trim();
}

async function loadConfig() {
  const data = await api("/api/config");
  state.config = data.config;
  $("config-path-label").textContent = data.configPath;
  renderProfileDropdown();
  populateEnvForm();
}

async function persistConfig(msg = "Saved realtime config!") {
  const data = await api("/api/config", { method: "PUT", body: JSON.stringify(state.config) });
  state.config = data.config;
  renderProfileDropdown();
  populateEnvForm();
  showToast(msg);
}

$("header-profile-select").addEventListener("change", async (e) => {
  state.config.activeProfileId = e.target.value;
  await persistConfig(`Switched active profile -> ${getActiveProfile().name}`);
  pingHealth();
});

$("btn-save-config").addEventListener("click", async () => {
  try {
    collectFormIntoConfig();
    await persistConfig("Environment settings saved & hot-reloaded!");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-new-profile").addEventListener("click", async () => {
  const idx = state.config.profiles.length + 1;
  const id = `project-${idx}`;
  state.config.profiles.push({
    id, name: `Project ${idx}`, repo: "", envMode: "fullstack-local",
    feUrl: "http://localhost:5173", beUrl: "http://localhost:8080",
    feHealthUrl: "", beHealthUrl: "", feCmd: "", feCwd: "", beCmd: "", beCwd: "",
    verifyScript: "", storageState: "",
  });
  state.config.activeProfileId = id;
  await persistConfig("Created new project profile!");
});

$("btn-delete-profile").addEventListener("click", async () => {
  if (state.config.profiles.length <= 1) return showToast("At least one profile must remain.", true);
  const active = getActiveProfile();
  state.config.profiles = state.config.profiles.filter((p) => p.id !== active.id);
  state.config.activeProfileId = state.config.profiles[0].id;
  await persistConfig(`Deleted profile '${active.name}'`);
});

// Health Check
function setPill(el, label, res) {
  if (!res.url) {
    el.className = "pill pill-muted";
    el.textContent = `${label}: NOT SET`;
    el.title = "Configure URL in Realtime Env & Profiles tab";
    return;
  }
  el.className = "pill " + (res.ok ? "pill-ok" : "pill-fail");
  el.textContent = res.ok ? `${label}: UP (${res.status})` : `${label}: DOWN`;
  el.title = `${res.url} — ${res.ok ? `HTTP ${res.status}` : res.error || "unreachable"}`;
}

async function pingHealth() {
  try {
    const res = await api("/api/health-check", {
      method: "POST",
      body: JSON.stringify({ profileId: state.config.activeProfileId }),
    });
    setPill($("pill-fe"), "FE", res.fe);
    setPill($("pill-be"), "BE", res.be);
  } catch (err) {
    showToast(`Health check failed: ${err.message}`, true);
  }
}
$("btn-ping-health").addEventListener("click", pingHealth);

// Deterministic Milestone Stepper & SSE
function renderMilestones(job) {
  const ol = $("milestone-stepper");
  ol.innerHTML = "";
  const list = job.milestones || [];
  list.forEach((label, idx) => {
    const li = document.createElement("li");
    li.className = "ms-item";
    if (job.status === "passed" || idx < job.completedSteps) {
      li.classList.add("ms-done");
      li.textContent = `✓ ${idx + 1}. ${label}`;
    } else if (idx === job.completedSteps && job.status === "running") {
      li.classList.add("ms-active");
      li.textContent = `● ${idx + 1}. ${label}`;
    } else if (idx === job.completedSteps && (job.status === "failed" || job.status === "stopped")) {
      li.classList.add("ms-fail");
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
  if (state.jobs.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No jobs run in this session yet.";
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
    badge.className = "pill " + (job.status === "passed" ? "pill-ok" : job.status === "running" ? "pill-run" : "pill-fail");
    badge.textContent = job.status.toUpperCase();
    btn.append(title, badge);
    btn.addEventListener("click", () => attachToJob(job.id));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

function updateActiveJobHeader(job) {
  $("active-job-title").textContent = job.label;
  $("active-job-meta").textContent = `Job ${job.id} · ${job.status.toUpperCase()} · ${job.phase} (${job.completedSteps}/${job.totalSteps} milestones)`;
  $("btn-stop-job").disabled = job.status !== "running";
  renderMilestones(job);
  const evBtn = $("btn-open-job-evidence");
  evBtn.hidden = !(job.evidenceRunId && job.status === "passed");
  evBtn.dataset.runId = job.evidenceRunId || "";
}

function appendLogLine(entry) {
  const pre = $("terminal-output");
  pre.textContent += `[${entry.ts}] ${entry.stream === "stderr" ? "[ERR] " : ""}${entry.line}\n`;
  pre.scrollTop = pre.scrollHeight;
}

function attachToJob(jobId) {
  state.activeJobId = jobId;
  renderJobsList();
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  let currentJob = null;
  const es = new EventSource(`/api/jobs/${jobId}/stream`);
  state.eventSource = es;

  es.addEventListener("snapshot", (e) => {
    currentJob = JSON.parse(e.data);
    updateActiveJobHeader(currentJob);
    $("terminal-output").textContent = "";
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
      showToast("Verification passed! Click 'Open Evidence' to inspect video & screenshots.");
    }
  });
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

$("btn-run-intake").addEventListener("click", () => triggerAction("pr-intake", { repo: $("run-repo").value.trim(), prNumber: $("run-pr").value.trim(), strict: $("run-strict").checked }));
$("btn-run-verify").addEventListener("click", () => triggerAction("visual-verify-run", { headed: $("run-headed").checked }));
$("btn-run-demo").addEventListener("click", () => triggerAction("visual-verify-demo", {}));
$("btn-run-sec").addEventListener("click", () => triggerAction("security-scan", { staged: false }));
$("btn-run-sec-staged").addEventListener("click", () => triggerAction("security-scan", { staged: true }));
$("btn-run-tests").addEventListener("click", () => triggerAction("run-tests", {}));
$("btn-stop-job").addEventListener("click", async () => {
  if (!state.activeJobId) return;
  try { await api(`/api/jobs/${state.activeJobId}/stop`, { method: "POST" }); showToast("Stop signal sent."); }
  catch (err) { showToast(err.message, true); }
});
$("btn-open-job-evidence").addEventListener("click", async (e) => {
  const runId = e.currentTarget.dataset.runId;
  selectTab($("tab-evidence"));
  await loadEvidence(runId);
});

// Evidence Viewer
function renderSelectedEvidence(runId) {
  const run = state.evidenceRuns.find((r) => r.runId === runId) || state.evidenceRuns[0];
  if (!run) { $("evidence-empty").hidden = false; $("evidence-content").hidden = true; return; }
  $("evidence-empty").hidden = true;
  $("evidence-content").hidden = false;

  const banner = $("env-proof-banner");
  banner.innerHTML = "";
  const env = run.networkProof?.environment;
  const audit = run.networkProof?.audit;
  if (env) {
    for (const txt of [
      `Mode: ${env.envMode}`,
      `FE: ${env.feUrl}`,
      `BE: ${env.beUrl}`,
      `Live API Calls: ${audit?.totalApiCalls ?? 0}`,
      `Origin: ${audit?.originValid ? "VERIFIED" : "MISMATCH"}`,
    ]) {
      const span = document.createElement("span");
      span.className = "pill " + (txt.includes("MISMATCH") ? "pill-fail" : "pill-ok");
      span.textContent = txt;
      banner.appendChild(span);
    }
  } else {
    banner.textContent = `Run ID: ${run.runId}`;
  }

  const video = $("evidence-video");
  if (run.video) {
    video.src = `/api/evidence-file?run=${encodeURIComponent(run.runId)}&file=${encodeURIComponent(run.video)}`;
    video.hidden = false;
  } else {
    video.removeAttribute("src");
    video.hidden = true;
  }

  const gallery = $("screenshot-gallery");
  gallery.innerHTML = "";
  for (const shot of run.screenshots) {
    const url = `/api/evidence-file?run=${encodeURIComponent(run.runId)}&file=${encodeURIComponent(shot)}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shot-card";
    const img = document.createElement("img");
    img.src = url;
    img.alt = shot;
    img.loading = "lazy";
    const label = document.createElement("span");
    label.textContent = shot;
    btn.append(img, label);
    btn.addEventListener("click", () => {
      $("lightbox-title").textContent = `${run.runId} / ${shot}`;
      $("lightbox-img").src = url;
      lightbox.showModal();
    });
    gallery.appendChild(btn);
  }

  const ntbody = $("network-tbody");
  ntbody.innerHTML = "";
  const calls = run.networkProof?.apiCalls || [];
  if (calls.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4; td.className = "muted"; td.textContent = "No API calls recorded.";
    tr.appendChild(td); ntbody.appendChild(tr);
  } else {
    for (const c of calls) {
      const tr = document.createElement("tr");
      for (const val of [c.method, c.origin, c.pathname, String(c.status)]) {
        const td = document.createElement("td");
        td.textContent = val;
        tr.appendChild(td);
      }
      ntbody.appendChild(tr);
    }
  }
  $("evidence-md-preview").textContent = run.evidenceTableMd || "(No evidence-table.md)";
}

async function loadEvidence(preferredRunId = null) {
  try {
    const data = await api("/api/evidence");
    $("evidence-root-label").textContent = data.evidenceRoot;
    state.evidenceRuns = data.runs;
    const sel = $("evidence-run-select");
    sel.innerHTML = "";
    for (const r of state.evidenceRuns) {
      const opt = document.createElement("option");
      opt.value = r.runId;
      opt.textContent = `${r.runId} (${r.screenshots.length} shots${r.video ? " + video" : ""})`;
      sel.appendChild(opt);
    }
    const chosen = preferredRunId || state.evidenceRuns[0]?.runId;
    if (chosen) sel.value = chosen;
    renderSelectedEvidence(chosen);
  } catch (err) {
    showToast(`Failed to load evidence: ${err.message}`, true);
  }
}

$("evidence-run-select").addEventListener("change", (e) => renderSelectedEvidence(e.target.value));
$("btn-refresh-evidence").addEventListener("click", () => loadEvidence($("evidence-run-select").value));
$("btn-copy-table").addEventListener("click", async () => {
  const md = $("evidence-md-preview").textContent;
  if (!md) return;
  try { await navigator.clipboard.writeText(md); showToast("Copied evidence-table.md!"); }
  catch { showToast("Copy from preview box below.", true); }
});

// Usage Logs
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
    td.colSpan = 9; td.className = "muted"; td.textContent = "No matching usage log rows.";
    tr.appendChild(td); tbody.appendChild(tr);
    return;
  }
  for (const r of filtered) {
    const tr = document.createElement("tr");
    [r.timestamp, r.task, r.type, r.mode, `${r.baselineMin}m`, `${r.actualMin}m`, r.autoSteps, r.status, r.notes].forEach((v, idx) => {
      const td = document.createElement("td");
      if (idx === 7) {
        const pill = document.createElement("span");
        pill.className = "pill " + (v === "PASS" ? "pill-ok" : "pill-fail");
        pill.textContent = v;
        td.appendChild(pill);
      } else {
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
    renderUsageRows($("log-filter").value);
  } catch (err) {
    showToast(`Failed to load logs: ${err.message}`, true);
  }
}

$("log-filter").addEventListener("input", (e) => renderUsageRows(e.target.value));
$("btn-refresh-logs").addEventListener("click", loadUsageLogs);

(async function boot() {
  try {
    await loadConfig();
    await refreshJobs();
    pingHealth();
  } catch (err) {
    showToast(`Console init error: ${err.message}`, true);
  }
})();
