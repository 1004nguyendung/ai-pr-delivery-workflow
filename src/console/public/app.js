const state = {
  config: null,
  jobs: [],
  activeJobId: null,
  eventSource: null,
  evidenceRuns: [],
  usageRows: [],
  openspec: null,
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
  $("f-ignoreOrigins").value = p.ignoreOrigins || "";
  $("f-testCmd").value = p.testCmd || "";
  $("f-evidenceRoot").value = state.config.evidenceRoot;
  $("f-usageLogFile").value = state.config.usageLogFile;
  const whInput = $("f-webhookUrl");
  whInput.value = "";
  whInput.placeholder = state.config.webhookUrlSet
    ? "Saved securely (leave blank to keep)"
    : "https://hooks.slack.com/services/... (stored 0600)";
  $("f-backlogSpaceHost").value = state.config.integrations?.backlogSpaceHost || "";
  $("f-githubAuthState").value = state.config.integrations?.githubAuthState || "";
  const bkInput = $("f-backlogApiKey");
  bkInput.value = "";
  bkInput.placeholder = state.config.integrations?.backlogApiKeySet
    ? "Saved securely (leave blank to keep)"
    : "Paste Backlog API key (stored 0600)";
  $("run-repo").value = p.repo || "";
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
  p.ignoreOrigins = $("f-ignoreOrigins").value.trim();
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

async function persistConfig(msg = "Saved realtime config!") {
  const data = await api("/api/config", { method: "PUT", body: JSON.stringify(state.config) });
  state.config = data.config;
  renderProfileDropdown();
  populateEnvForm();
  showToast(msg);
}

$("header-profile-select").addEventListener("change", async (e) => {
  try {
    state.config.activeProfileId = e.target.value;
    await persistConfig(`Switched profile -> ${getActiveProfile().name}`);
    pingHealth();
    loadOpenSpec();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-save-config").addEventListener("click", async () => {
  try {
    collectFormIntoConfig();
    await persistConfig("Environment settings saved & hot-reloaded!");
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
    await persistConfig("Cleared saved Backlog API key.");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-clear-webhook").addEventListener("click", async () => {
  try {
    collectFormIntoConfig();
    state.config.webhookUrl = "";
    state.config.clearWebhookUrl = true;
    await persistConfig("Cleared saved Slack Webhook URL.");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-new-profile").addEventListener("click", async () => {
  try {
    const existingIds = new Set(state.config.profiles.map((p) => p.id));
    let idx = state.config.profiles.length + 1;
    let id = `project-${idx}`;
    while (existingIds.has(id)) {
      idx += 1;
      id = `project-${idx}`;
    }
    state.config.profiles.push({
      id, name: `Project ${idx}`, repo: "", envMode: "fe-local-be-dev",
      feUrl: "", beUrl: "", feHealthUrl: "", beHealthUrl: "",
      feCmd: "", feCwd: "", beCmd: "", beCwd: "", verifyScript: "", storageState: "",
      ignoreOrigins: "", testCmd: "",
    });
    state.config.activeProfileId = id;
    await persistConfig("Created new profile!");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("btn-delete-profile").addEventListener("click", async () => {
  if (state.config.profiles.length <= 1) return showToast("At least one profile must remain.", true);
  try {
    const active = getActiveProfile();
    state.config.profiles = state.config.profiles.filter((p) => p.id !== active.id);
    state.config.activeProfileId = state.config.profiles[0].id;
    await persistConfig(`Deleted profile '${active.name}'`);
  } catch (err) {
    showToast(err.message, true);
  }
});

function renderOpenSpecSummary() {
  const box = $("openspec-summary");
  const data = state.openspec;
  if (!data) return;
  const scopeTag = data.isWorkflowSelfRepo
    ? `Workspace: ${data.projectDir} (workflow repo — set FE/BE Working Directory in Realtime Env for your project)`
    : `Workspace: ${data.projectDir}`;
  if (!data.initialized) {
    box.textContent = `${scopeTag} · No openspec/ folder. Click 'Init Local' (adds openspec/ to .git/info/exclude).`;
    return;
  }
  if (data.changes.length === 0) {
    box.textContent = `${scopeTag} · OpenSpec active (${data.mainSpecsCount} main specs) — no open changes.`;
    return;
  }
  const selectedId = $("openspec-change-select").value;
  const chosen = data.changes.find((c) => c.id === selectedId) || data.changes[0];
  box.textContent = `${scopeTag} · Active: ${chosen.id} — Tasks ${chosen.tasks.done}/${chosen.tasks.total} (${chosen.tasks.pct}%) · ${chosen.scenariosCount} Scenarios`;
}

function selectedRepoLayer() {
  return $("run-repo-layer")?.value || "fe";
}

// OpenSpec Workspace Loader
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
    box.textContent = `OpenSpec check error: ${err.message}`;
  }
}

$("run-repo-layer").addEventListener("change", loadOpenSpec);
$("openspec-change-select").addEventListener("change", renderOpenSpecSummary);
$("btn-refresh-openspec").addEventListener("click", loadOpenSpec);
$("btn-run-openspec").addEventListener("click", () => {
  triggerAction("openspec-validate", { changeId: $("openspec-change-select").value, repoLayer: selectedRepoLayer() });
});
$("btn-scaffold-openspec").addEventListener("click", () => {
  const changeId = $("openspec-change-select").value;
  if (!changeId) {
    showToast("Select a specific OpenSpec change from the dropdown before scaffolding.", true);
    return;
  }
  triggerAction("openspec-scaffold", { changeId, repoLayer: selectedRepoLayer() });
});
$("btn-init-openspec").addEventListener("click", () => {
  triggerAction("openspec-init-local", { repoLayer: selectedRepoLayer() });
});
$("btn-archive-openspec").addEventListener("click", () => {
  const changeId = $("openspec-change-select").value;
  if (!changeId) {
    showToast("Select a specific OpenSpec change from the dropdown before archiving.", true);
    return;
  }
  const selfWarn = state.openspec?.isWorkflowSelfRepo
    ? "\n\nWARNING: Active workspace is the workflow repository itself (set FE/BE Working Directory in Realtime Env to target another project)."
    : "";
  if (!window.confirm(`Archive OpenSpec change '${changeId}' in ${state.openspec?.projectDir || "current workspace"}?${selfWarn}`)) {
    return;
  }
  triggerAction("openspec-archive", { changeId, repoLayer: selectedRepoLayer() });
});

// Health Check
function setPill(el, label, res) {
  if (!res.url) {
    el.className = "pill pill-muted";
    el.textContent = `${label}: NOT SET`;
    el.title = "Configure URL in Realtime Env tab";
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
  (job.milestones || []).forEach((label, idx) => {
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
  evBtn.hidden = !(job.evidenceRunId && job.status !== "running");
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
  if (state.eventSource) { state.eventSource.close(); state.eventSource = null; }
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
      showToast("Verification passed! Click 'Open Visual Board' to inspect video & AC cards.");
    }
    if (currentJob.action === "openspec-init-local" || currentJob.action === "openspec-archive") {
      loadOpenSpec();
    }
    if ((currentJob.action === "auth-save" || currentJob.action === "openspec-scaffold") && currentJob.status === "passed") {
      await loadConfig();
      showToast(
        currentJob.action === "auth-save"
          ? "Saved auth session & synced path into settings!"
          : "Scaffolded verify script & bound to profile settings!"
      );
    }
    if (currentJob.action === "evidence-upload" && currentJob.status === "passed") {
      showToast("Evidence uploaded successfully!");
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

$("btn-run-ticket").addEventListener("click", () => triggerAction("ticket-fetch", { ticket: $("run-ticket").value.trim() }));
$("btn-run-intake").addEventListener("click", () => triggerAction("pr-intake", { repo: $("run-repo").value.trim(), prNumber: $("run-pr").value.trim(), strict: $("run-strict").checked }));
$("btn-run-verify").addEventListener("click", () =>
  triggerAction("visual-verify-run", {
    headed: $("run-headed").checked,
    requireApiCalls: $("run-require-api").checked,
    allow5xx: $("run-allow-5xx").checked,
    allowFailedAc: $("run-allow-failed-ac").checked,
    autoLogTask: $("run-auto-log-task").value.trim(),
  })
);
$("btn-run-demo").addEventListener("click", () => triggerAction("visual-verify-demo", {}));
$("btn-auth-save").addEventListener("click", () => triggerAction("auth-save", {}));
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
  try { await api(`/api/jobs/${state.activeJobId}/stop`, { method: "POST" }); showToast("Stop signal sent."); }
  catch (err) { showToast(err.message, true); }
});
$("btn-open-job-evidence").addEventListener("click", async (e) => {
  const runId = e.currentTarget.dataset.runId;
  selectTab($("tab-evidence"), { skipReload: true });
  await loadEvidence(runId);
});

// Executive Visual Evidence Board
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
  // Graceful fallback for older runs without evidence-meta.json
  return run.screenshots.map((f) => ({
    acId: f.replace(/\.(png|jpe?g|webp|gif)$/i, ""),
    caption: `Verified screenshot artifact (${f})`,
    passed: true,
    relativePath: f,
    videoTimeSec: null,
  }));
}

function renderSelectedEvidence(runId) {
  const run = state.evidenceRuns.find((r) => r.runId === runId) || state.evidenceRuns[0];
  if (!run) { $("evidence-empty").hidden = false; $("evidence-content").hidden = true; return; }
  $("evidence-empty").hidden = true;
  $("evidence-content").hidden = false;

  const captures = buildCapturesList(run);
  const passedCount = captures.filter((c) => c.passed).length;
  $("evidence-run-title").textContent = run.meta?.title || `Visual Evidence Board — ${run.runId}`;
  $("ac-pass-pill").textContent = `${passedCount} / ${captures.length} PASS`;
  $("ac-pass-pill").className = "pill " + (passedCount === captures.length ? "pill-ok" : "pill-fail");
  $("video-duration-pill").textContent = run.meta?.durationSec ? `${run.meta.durationSec}s` : "Recorded";

  // Top Proof Strip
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
    const span = document.createElement("span");
    span.className = "pill pill-muted";
    span.textContent = `Run: ${run.runId}`;
    banner.appendChild(span);
  }

  // Video Player with crisp AC-1 poster (eliminates black box / spinner flash)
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

  // Clickable Step Timeline
  const tl = $("cue-timeline");
  tl.innerHTML = "";
  const cues = run.meta?.cues || [];
  if (cues.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Run a new verification to populate interactive step timeline timestamps.";
    tl.appendChild(li);
  } else {
    for (const cue of cues) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cue-btn";
      const tm = document.createElement("span");
      tm.className = "cue-time";
      tm.textContent = fmtSec(cue.startSec);
      const tx = document.createElement("span");
      tx.textContent = cue.text;
      btn.append(tm, tx);
      btn.addEventListener("click", () => seekVideoTo(cue.startSec));
      li.appendChild(btn);
      tl.appendChild(li);
    }
  }

  // Full-Width Readable AC Evidence Cards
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
    idPill.className = "pill pill-run";
    idPill.textContent = cap.acId;
    const stPill = document.createElement("span");
    stPill.className = "pill " + (cap.passed ? "pill-ok" : "pill-fail");
    stPill.textContent = cap.passed ? "✓ PASS" : "✗ FAIL";
    badges.append(idPill, stPill);

    const actions = document.createElement("div");
    actions.className = "row-actions";
    if (cap.videoTimeSec !== null && cap.videoTimeSec !== undefined && run.video) {
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "btn btn-secondary btn-sm";
      jumpBtn.textContent = `▶ Jump ${fmtSec(cap.videoTimeSec)}`;
      jumpBtn.addEventListener("click", () => seekVideoTo(cap.videoTimeSec));
      actions.appendChild(jumpBtn);
    }
    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "btn btn-secondary btn-sm";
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

  // Network Proof API Table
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
    state.evidenceRuns = data.runs;
    const sel = $("evidence-run-select");
    sel.innerHTML = "";
    for (const r of state.evidenceRuns) {
      const opt = document.createElement("option");
      opt.value = r.runId;
      const n = r.meta?.captures?.length ?? r.screenshots.length;
      opt.textContent = `${r.runId} (${n} ACs${r.video ? " + video" : ""})`;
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
$("btn-open-evidence-folder").addEventListener("click", async () => {
  const runId = $("evidence-run-select").value;
  if (!runId) return showToast("No evidence run selected.", true);
  try {
    const res = await api("/api/evidence/open", { method: "POST", body: JSON.stringify({ runId }) });
    showToast(`Opened folder: ${res.dir}`);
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
  if (!runnerTicket && !runnerPr) {
    return showToast("No ticket or PR filled in Live Runner tab yet.", true);
  }
  if (runnerTicket) $("upload-ticket").value = runnerTicket;
  if (runnerPr) $("upload-pr").value = runnerPr;
  showToast("Copied Ticket / PR from Live Runner — review before uploading.");
});
$("btn-upload-evidence").addEventListener("click", async () => {
  const runId = $("evidence-run-select").value;
  if (!runId) return showToast("No evidence run selected.", true);
  const ticket = $("upload-ticket").value.trim();
  const pr = $("upload-pr").value.trim();
  if (!ticket && !pr) {
    return showToast("Enter a Backlog ticket key/URL and/or GitHub PR URL (or click 'Fill from Runner') before uploading.", true);
  }
  selectTab($("tab-runner"));
  await triggerAction("evidence-upload", {
    runId,
    ticket,
    pr,
    updatePrBody: $("upload-pr-body").checked,
    cleanup: $("upload-cleanup").checked,
  });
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
    await Promise.all([refreshJobs(), loadOpenSpec()]);
    pingHealth();
  } catch (err) {
    showToast(`Console init error: ${err.message}`, true);
  }
})();
