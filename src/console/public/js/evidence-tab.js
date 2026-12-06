import { $, api, fmtSec, selectTab, showToast, state } from "./state.js";

let onTriggerAction = () => {};
export function configureEvidenceTab({ triggerAction }) {
  onTriggerAction = triggerAction;
}

function seekVideoTo(seconds) {
  const video = $("evidence-video");
  if (!video || video.hidden) return;
  const target = Math.max(0, Number(seconds) || 0);
  const doSeek = () => {
    try {
      video.currentTime = target;
    } catch {
      // ignore seek error before metadata
    }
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

function openLightbox(title, caption, imgUrl) {
  const lightbox = $("lightbox-dialog");
  $("lightbox-title").textContent = title;
  $("lightbox-caption").textContent = caption;
  $("lightbox-img").src = imgUrl;
  lightbox.showModal();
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
        imgBtn.addEventListener("click", () =>
          openLightbox(`${acId} (${label}) — ${cap.passed ? "PASS" : "FAIL"}`, cap.caption, imgUrl)
        );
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

export function renderSelectedEvidence(runId) {
  const run = state.evidenceRuns.find((r) => r.runId === runId) || state.evidenceRuns[0];
  if (!run) {
    $("evidence-empty").hidden = false;
    $("evidence-content").hidden = true;
    return;
  }
  $("evidence-empty").hidden = true;
  $("evidence-content").hidden = false;

  const isAborted = Boolean(run.networkProof?.aborted);
  const captures = buildCapturesList(run);
  const passedCount = captures.filter((c) => c.passed).length;
  $("evidence-run-title").textContent = run.meta?.title || `Visual Evidence — ${run.runId}`;
  const acPill = $("ac-pass-pill");
  if (isAborted && captures.length === 0) {
    acPill.textContent = "ABORTED";
    acPill.className = "tag tabular tag-fail";
  } else if (captures.length === 0) {
    acPill.textContent = "0 ACs";
    acPill.className = "tag tabular tag-neutral";
  } else {
    acPill.textContent = `${passedCount} / ${captures.length} PASS`;
    acPill.className = "tag tabular " + (passedCount === captures.length ? "tag-ok" : "tag-fail");
  }
  $("video-duration-pill").textContent = run.meta?.durationSec ? `${run.meta.durationSec}s` : isAborted ? "Aborted" : "Recorded";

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
    const originBadge = isAborted
      ? ["Origin: ABORTED", "tag-fail"]
      : audit
        ? [`Origin: ${audit.originValid ? "VERIFIED" : "MISMATCH"}`, audit.originValid ? "tag-ok" : "tag-fail"]
        : ["Origin: UNVERIFIED", "tag-neutral"];
    const items = [
      [`Mode: ${env.envMode}`, "tag-neutral"],
      ...(env.portPolicy ? [[`Port: ${env.portPolicy}`, "tag-neutral"]] : []),
      ...feItems,
      [`BE: ${env.beUrl}`, "tag-neutral"],
      [`API Calls: ${audit?.totalApiCalls ?? run.networkProof?.apiCalls?.length ?? 0}`, "tag-accent"],
      originBadge,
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
  video.pause();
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
    video.removeAttribute("poster");
    video.load();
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
    const openZoom = () => openLightbox(`${cap.acId} — ${cap.passed ? "PASS" : "FAIL"}`, cap.caption, imgUrl);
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

export async function loadEvidence(preferredRunId = null) {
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

export function initEvidenceTab() {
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
    await onTriggerAction("evidence-upload", {
      runId,
      ticket,
      pr,
      ...(Number.isFinite(maxFileMb) && maxFileMb > 0 ? { maxFileMb } : {}),
      updatePrBody: $("upload-pr-body").checked,
      headed: $("upload-headed").checked,
      cleanup: $("upload-cleanup").checked,
    });
  });
}
