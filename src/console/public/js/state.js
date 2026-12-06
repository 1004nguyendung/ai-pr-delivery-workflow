export const APP_PRESETS = {
  advertiser: { id: "advertiser", name: "Advertiser", url: "http://localhost:5173" },
  publisher: { id: "publisher", name: "Publisher", url: "http://localhost:5174" },
  admin: { id: "admin", name: "Admin", url: "http://localhost:5175" },
};

export const state = {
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
  rawLogLines: [],
};

export const $ = (id) => document.getElementById(id);

export function fmtSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, "0")}`;
}

let toastTimer = null;
export function showToast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.style.borderColor = isError ? "rgba(244,63,94,0.6)" : "rgba(99,102,241,0.55)";
  el.style.color = isError ? "#fda4af" : "#e4e4e7";
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 4400);
}

export async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export function setDirty(dirty) {
  state.envDirty = Boolean(dirty);
  const bar = $("unsaved-bar");
  if (bar) bar.hidden = !state.envDirty;
}

export function getActiveProfile() {
  if (!state.config) return null;
  return state.config.profiles.find((p) => p.id === state.config.activeProfileId) || state.config.profiles[0];
}

export function getEffectiveApps(profile) {
  if (!profile) return [];
  if (Array.isArray(profile.apps) && profile.apps.length > 0) return profile.apps;
  if (profile.feUrl || profile.feCwd || profile.feCmd) {
    return [
      {
        id: "default",
        name: "Frontend",
        url: profile.feUrl || "",
        healthUrl: profile.feHealthUrl || "",
        cmd: profile.feCmd || "",
        cwd: profile.feCwd || "",
        storageState: profile.storageState || "",
        testCmd: profile.feTestCmd || profile.testCmd || "",
        repo: profile.repo || "",
      },
    ];
  }
  return [];
}

export function selectedRepoLayer() {
  return $("run-repo-layer")?.value || "fe";
}

const tabReloadCallbacks = new Map();
export function registerTabLoader(panelId, fn) {
  tabReloadCallbacks.set(panelId, fn);
}

const tabs = [...document.querySelectorAll('[role="tab"]')];
const panels = [...document.querySelectorAll('[role="tabpanel"]')];

export function selectTab(targetTab, { skipReload = false } = {}) {
  for (const t of tabs) {
    const selected = t === targetTab;
    t.setAttribute("aria-selected", String(selected));
    t.tabIndex = selected ? 0 : -1;
  }
  for (const p of panels) p.hidden = p.id !== targetTab.dataset.panel;
  if (!skipReload) {
    const loader = tabReloadCallbacks.get(targetTab.dataset.panel);
    if (loader) loader();
  }
}

export function initTabsAndLightbox() {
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
}
