import { configureEnvTab, initEnvTab, loadConfig, pingHealth } from "./js/env-tab.js";
import { configureEvidenceTab, initEvidenceTab, loadEvidence } from "./js/evidence-tab.js";
import { initMetricsTab, loadUsageLogs } from "./js/metrics-tab.js";
import { configureOnboarding, initOnboarding, loadSetupStatus, updateChatCommandPreview } from "./js/onboarding.js";
import {
  configureRunnerTab,
  initRunnerTab,
  loadOpenSpec,
  refreshJobs,
  renderRunnerScopeControls,
  triggerAction,
  triggerPrimaryAppAuthSave,
} from "./js/runner-tab.js";
import { initTabsAndLightbox, registerTabLoader, showToast } from "./js/state.js";

configureEnvTab({
  onConfigUpdated: () => {
    renderRunnerScopeControls();
    loadSetupStatus();
    updateChatCommandPreview();
  },
  onTriggerAction: triggerAction,
  onReloadOpenSpec: loadOpenSpec,
});
configureRunnerTab({
  onReloadConfig: loadConfig,
  onLoadEvidence: loadEvidence,
  onRefreshSetup: loadSetupStatus,
});
configureEvidenceTab({
  triggerAction,
});
configureOnboarding({
  onTriggerAction: triggerAction,
  onSavePrimaryAppAuth: triggerPrimaryAppAuthSave,
});

registerTabLoader("panel-evidence", () => loadEvidence());
registerTabLoader("panel-logs", () => loadUsageLogs());

initTabsAndLightbox();
initEnvTab();
initRunnerTab();
initOnboarding();
initEvidenceTab();
initMetricsTab();

(async function boot() {
  try {
    await loadConfig();
    await Promise.all([refreshJobs(), loadOpenSpec(), loadSetupStatus()]);
    pingHealth();
  } catch (err) {
    showToast(`Console init error: ${err.message}`, true);
  }
})();
