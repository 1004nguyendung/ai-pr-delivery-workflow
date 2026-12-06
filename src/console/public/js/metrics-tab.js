import { $, api, showToast, state } from "./state.js";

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

export async function loadUsageLogs() {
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

export function initMetricsTab() {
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
          stepsAuto: $("l-steps").value.trim() === "" ? null : Number($("l-steps").value),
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
}
