import {
  $,
  api,
  getActiveProfile,
  getEffectiveApps,
  selectedRepoLayer,
  selectTab,
  showToast,
  state,
} from "./state.js";

const MAX_TERMINAL_LINES = 2000;

let hooks = {
  onReloadConfig: async () => {},
  onLoadEvidence: async () => {},
  onRefreshSetup: async () => {},
};

export function configureRunnerTab(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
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

export function renderRunnerScopeControls() {
  const p = getActiveProfile();
  if (!p) return;
  const apps = getEffectiveApps(p);

  $("badge-env-mode").textContent = p.envMode || "fe-local-be-dev";
  const policy = p.portPolicy || "strict";
  $("badge-port-policy").textContent = `port: ${policy}`;
  $("run-port-policy").value = policy;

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
      btn.setAttribute("aria-pressed", String(state.selectedVerifyApps.has(app.id)));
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

export async function loadOpenSpec() {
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
  while (box.childElementCount > MAX_TERMINAL_LINES) {
    box.firstElementChild?.remove();
  }
  box.scrollTop = box.scrollHeight;
  state.rawLogLines.push(`[${entry.ts}] ${entry.line}`);
  if (state.rawLogLines.length > MAX_TERMINAL_LINES) {
    state.rawLogLines.shift();
  }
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
    $("terminal-output").innerHTML = "";
    state.rawLogLines = [];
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
      hooks.onRefreshSetup();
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
        await hooks.onReloadConfig();
        hooks.onRefreshSetup();
        showToast(
          currentJob.action === "auth-save"
            ? "Saved auth session & synced path into workspace settings."
            : "Scaffolded verify script & bound to workspace. Bind real locators & captureAC() before running."
        );
      }
    }
    if (currentJob.action === "evidence-upload" && currentJob.status === "passed") {
      showToast("Evidence published successfully.");
      hooks.onLoadEvidence();
    }
  });

  es.onerror = () => {
    es.close();
    if (state.eventSource === es) state.eventSource = null;
    refreshJobs().catch(() => {});
  };
}

export async function refreshJobs() {
  const data = await api("/api/jobs");
  state.jobs = data.jobs;
  renderJobsList();
}

export async function triggerAction(action, params = {}) {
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

export function triggerPrimaryAppAuthSave() {
  const target = resolveAuthButtonTargetApp();
  triggerAction("auth-save", target && target.id !== "default" ? { appId: target.id } : {});
}

export function initRunnerTab() {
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

  $("btn-copy-logs").addEventListener("click", async () => {
    if (state.rawLogLines.length === 0) return;
    try {
      await navigator.clipboard.writeText(state.rawLogLines.join("\n") + "\n");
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
      } catch {
        // ignore invalid URL
      }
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
    await hooks.onLoadEvidence(runId);
  });
}
