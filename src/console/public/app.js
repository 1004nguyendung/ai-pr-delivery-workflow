import { configureEnvTab, initEnvTab, loadConfig, pingHealth } from "./js/env-tab.js";
import { configureEvidenceTab, initEvidenceTab, loadEvidence } from "./js/evidence-tab.js";
import { initMetricsTab, loadUsageLogs } from "./js/metrics-tab.js";
import {
  configureRunnerTab,
  initRunnerTab,
  loadOpenSpec,
  refreshJobs,
  renderRunnerScopeControls,
  triggerAction,
} from "./js/runner-tab.js";
import { initTabsAndLightbox, registerTabLoader, showToast } from "./js/state.js";

configureEnvTab({
  onConfigUpdated: renderRunnerScopeControls,
  onTriggerAction: triggerAction,
  onReloadOpenSpec: loadOpenSpec,
});
configureRunnerTab({
  onReloadConfig: loadConfig,
  onLoadEvidence: loadEvidence,
});
configureEvidenceTab({
  triggerAction,
});

registerTabLoader("panel-evidence", () => loadEvidence());
registerTabLoader("panel-logs", () => loadUsageLogs());

initTabsAndLightbox();
initEnvTab();
initRunnerTab();
initEvidenceTab();
initMetricsTab();

(async function boot() {
  try {
    await loadConfig();
    await Promise.all([refreshJobs(), loadOpenSpec()]);
    pingHealth();
  } catch (err) {
    showToast(`Console init error: ${err.message}`, true);
  }
})();
