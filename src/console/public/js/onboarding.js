import { getLang, t } from "./i18n.js";
import { $, api, getActiveProfile, selectTab, showToast } from "./state.js";

let hooks = {
  onTriggerAction: () => {},
  onSavePrimaryAppAuth: () => {},
};

let userToggledCard = false;

export function configureOnboarding(nextHooks) {
  hooks = { ...hooks, ...nextHooks };
}

function jumpToEnvField(fieldId) {
  selectTab($("tab-env"));
  const el = $(fieldId);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.focus();
  }
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    showToast("Clipboard unavailable — copy manually from the box.", true);
  }
}

function buildStepRow({ done, title, detail, actions = [] }) {
  const li = document.createElement("li");
  li.className = "onb-step" + (done ? " is-done" : "");

  const left = document.createElement("div");
  left.className = "onb-step-main";

  const mark = document.createElement("span");
  mark.className = "onb-mark " + (done ? "tag-ok" : "tag-neutral");
  mark.textContent = done ? "✓" : "•";

  const copy = document.createElement("div");
  copy.className = "onb-step-copy";
  const strong = document.createElement("strong");
  strong.textContent = title;
  const sub = document.createElement("span");
  sub.className = "view-sub";
  sub.textContent = detail;
  copy.append(strong, sub);

  left.append(mark, copy);
  li.appendChild(left);

  if (actions.length > 0) {
    const row = document.createElement("div");
    row.className = "btn-row";
    for (const act of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `btn ${act.variant || "btn-secondary"} btn-xs`;
      btn.textContent = act.label;
      btn.addEventListener("click", act.onClick);
      row.appendChild(btn);
    }
    li.appendChild(row);
  }

  return li;
}

export function updateChatCommandPreview() {
  const typeSel = $("onb-cmd-type");
  const targetInp = $("onb-cmd-target");
  const preview = $("onb-cmd-preview");
  if (!typeSel || !targetInp || !preview) return;

  const cmdType = typeSel.value || "task";
  let target = targetInp.value.trim();
  if (!target) {
    if (cmdType === "pr") {
      const repo = $("run-repo")?.value.trim() || "";
      const prNum = $("run-pr")?.value.trim() || "";
      if (/^https?:\/\/.+\/pull\/\d+/i.test(repo)) target = repo;
      else if (repo && prNum) target = `https://github.com/${repo}/pull/${prNum}`;
      else target = "https://github.com/org/repo/pull/99";
    } else {
      const ticket = $("run-ticket")?.value.trim() || "";
      const spaceHost = getActiveProfile() ? $("f-backlogSpaceHost")?.value.trim() : "";
      if (ticket) target = ticket;
      else if (spaceHost) target = `https://${spaceHost}/view/PROJ-123`;
      else target = "https://<space>.backlog.com/view/PROJ-123";
    }
  }
  preview.textContent = `${cmdType} ${target}`;
}

export async function loadSetupStatus() {
  const card = $("onboarding-card");
  const list = $("onboarding-steps");
  const badge = $("onboarding-progress-badge");
  const sub = $("onboarding-summary-sub");
  if (!card || !list || !badge) return;

  try {
    const status = await api("/api/setup-status");
    badge.textContent = status.allCoreReady
      ? `Ready ${status.completedCoreSteps}/${status.totalCoreSteps}`
      : `Setup ${status.completedCoreSteps}/${status.totalCoreSteps}`;
    badge.className = "tag tabular " + (status.allCoreReady ? "tag-ok" : "tag-warn");

    if (sub) {
      sub.textContent = status.allCoreReady ? t("onb.allReadySub") : t("onb.pendingSub");
    }

    if (!userToggledCard) {
      card.open = !status.allCoreReady;
    }

    list.innerHTML = "";
    const isVi = getLang() === "vi";

    // Step 1: Global installer (Skill + Trigger Rules + CLI)
    const linkedAgents = [
      status.install.antigravity ? "Antigravity" : null,
      status.install.claude ? "Claude Code" : null,
    ].filter(Boolean);
    const installDetail = status.install.ready
      ? isVi
        ? `Đã liên kết ${linkedAgents.join(" + ")} và lệnh pr-delivery toàn máy.`
        : `Linked for ${linkedAgents.join(" + ")} & global pr-delivery CLI.`
      : isVi
        ? `Chạy 1 lần tại ${status.repoRoot}: ${status.install.installCmd}`
        : `Run once in ${status.repoRoot}: ${status.install.installCmd}`;
    list.appendChild(
      buildStepRow({
        done: status.install.ready,
        title: t("onb.step1Title"),
        detail: installDetail,
        actions: status.install.ready
          ? []
          : [
              {
                label: t("onb.btnCopyInstall"),
                variant: "btn-primary",
                onClick: () => copyText(`cd ${status.repoRoot} && ${status.install.installCmd}`, "Copied install command."),
              },
            ],
      })
    );

    // Step 2: Workspace Apps & Backend
    const wsDetail = status.workspace.ready
      ? isVi
        ? `Dự án "${status.workspace.profileName}" đã có đủ App URL, thư mục và Backend.`
        : `Workspace "${status.workspace.profileName}" has App URL, Working Directory & Backend configured.`
      : isVi
        ? `Còn thiếu trong "${status.workspace.profileName}": ${status.workspace.missingItems.join(", ")}.`
        : `Missing in "${status.workspace.profileName}": ${status.workspace.missingItems.join(", ")}.`;
    list.appendChild(
      buildStepRow({
        done: status.workspace.ready,
        title: t("onb.step2Title"),
        detail: wsDetail,
        actions: [
          {
            label: status.workspace.ready ? t("onb.btnEditEnv") : t("onb.btnOpenEnv"),
            variant: status.workspace.ready ? "btn-ghost" : "btn-primary",
            onClick: () => jumpToEnvField(!status.workspace.hasAppsOrFe ? "detect-folder-input" : !status.workspace.hasBe ? "f-beUrl" : "detect-folder-input"),
          },
        ],
      })
    );

    // Step 3: Backlog Space + API Key
    const bkDetail = status.backlog.ready
      ? isVi
        ? "Đã lưu an toàn Backlog Space Host và API key (mode 0600)."
        : "Backlog Space Host & API key saved securely (mode 0600)."
      : !status.backlog.hasSpaceHost && !status.backlog.hasApiKey
        ? isVi
          ? "Nhập Backlog Space Host & API key ở tab Cài đặt dự án để tự lấy ticket."
          : "Set Backlog Space Host & API key in Apps & Env to fetch tickets automatically."
        : !status.backlog.hasSpaceHost
          ? isVi
            ? "Nhập Backlog Space Host (vd team.backlog.com) ở tab Cài đặt dự án."
            : "Set Backlog Space Host (e.g. team.backlog.com) in Apps & Env."
          : isVi
            ? "Dán Backlog API key ở tab Cài đặt dự án (lưu cục bộ, mode 0600)."
            : "Paste your Backlog API key in Apps & Env (stored locally, mode 0600).";
    list.appendChild(
      buildStepRow({
        done: status.backlog.ready,
        title: t("onb.step3Title"),
        detail: bkDetail,
        actions: [
          {
            label: status.backlog.ready ? t("onb.btnManageKey") : t("onb.btnSetBacklog"),
            variant: status.backlog.ready ? "btn-ghost" : "btn-primary",
            onClick: () => jumpToEnvField(!status.backlog.hasSpaceHost ? "f-backlogSpaceHost" : "f-backlogApiKey"),
          },
        ],
      })
    );

    // Step 4: Verify Machine (Demo / Evidence) & Optional Auth Sessions
    const authBits = [
      status.auth.appAuthReady ? "App Auth ✓" : isVi ? "Đăng nhập App (tùy chọn)" : "App Auth optional",
      status.auth.githubAuthReady ? "GitHub Auth ✓" : isVi ? "Đăng nhập GitHub (tùy chọn)" : "GitHub Auth optional",
    ].join(" · ");
    const verifyDetail = status.verified.ready
      ? isVi
        ? `Đã có ${status.verified.evidenceRunsCount} lượt quay bằng chứng (${authBits}).`
        : `${status.verified.evidenceRunsCount} evidence run(s) recorded (${authBits}).`
      : isVi
        ? `Chạy thử Demo 1 lần (~12s) để chắc chắn máy quay được video & ảnh AC (${authBits}).`
        : `Run Full-Stack Demo once (~12s) to confirm Playwright video & AC capture works (${authBits}).`;
    list.appendChild(
      buildStepRow({
        done: status.verified.ready,
        title: t("onb.step4Title"),
        detail: verifyDetail,
        actions: [
          {
            label: t("onb.btnRunDemo"),
            variant: status.verified.ready ? "btn-ghost" : "btn-primary",
            onClick: () => hooks.onTriggerAction("visual-verify-demo", {}),
          },
          ...(!status.auth.appAuthReady
            ? [{ label: t("onb.btnSaveAppAuth"), variant: "btn-secondary", onClick: () => hooks.onSavePrimaryAppAuth() }]
            : []),
          ...(!status.auth.githubAuthReady
            ? [
                {
                  label: t("onb.btnSaveGhAuth"),
                  variant: "btn-secondary",
                  onClick: () => hooks.onTriggerAction("auth-save", { target: "github" }),
                },
              ]
            : []),
        ],
      })
    );

    updateChatCommandPreview();
  } catch (err) {
    badge.textContent = "Check error";
    badge.className = "tag tag-fail";
    if (sub) sub.textContent = `Could not inspect setup status: ${err.message}`;
  }
}

export function initOnboarding() {
  const card = $("onboarding-card");
  if (card) {
    card.addEventListener("toggle", () => {
      userToggledCard = true;
    });
  }
  $("btn-recheck-setup")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    loadSetupStatus();
  });
  $("onb-cmd-type")?.addEventListener("change", updateChatCommandPreview);
  $("onb-cmd-target")?.addEventListener("input", updateChatCommandPreview);
  $("run-ticket")?.addEventListener("input", updateChatCommandPreview);
  $("run-repo")?.addEventListener("input", updateChatCommandPreview);
  $("run-pr")?.addEventListener("input", updateChatCommandPreview);
  $("btn-copy-chat-cmd")?.addEventListener("click", () => {
    const cmd = $("onb-cmd-preview")?.textContent?.trim() || "";
    if (!cmd) return;
    copyText(cmd, "Copied chat command — paste into Antigravity (agy) or Claude Code (claude) inside your project repo.");
  });
}
