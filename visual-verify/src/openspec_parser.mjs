/**
 * OpenSpec delta-spec parser & Playwright visual-verify script scaffolder.
 *
 * Parses OpenSpec `spec.md` sections (`ADDED`, `MODIFIED`, `REMOVED` Requirements
 * and `#### Scenario:` blocks with `GIVEN / WHEN / THEN` steps) and renders a
 * runnable Playwright visual verification script wired to VisualVerifyDriver.
 */

export function parseOpenSpec(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const scenarios = [];
  let currentChangeType = "ADDED";
  let currentRequirement = "";
  let currentScenario = null;

  const flushScenario = () => {
    if (currentScenario) {
      scenarios.push(currentScenario);
      currentScenario = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    const sectionMatch = line.match(/^##\s+(ADDED|MODIFIED|REMOVED)\s+Requirements/i);
    if (sectionMatch) {
      flushScenario();
      currentChangeType = sectionMatch[1].toUpperCase();
      continue;
    }

    const reqMatch = line.match(/^###\s+Requirement:\s*(.+)$/i);
    if (reqMatch) {
      flushScenario();
      currentRequirement = reqMatch[1].trim();
      continue;
    }

    const scenMatch = line.match(/^####\s+Scenario:\s*(.+)$/i);
    if (scenMatch) {
      flushScenario();
      const idx = scenarios.length + 1;
      currentScenario = {
        acId: `AC-${idx}`,
        changeType: currentChangeType,
        requirement: currentRequirement,
        title: scenMatch[1].trim(),
        steps: [],
      };
      continue;
    }

    const stepMatch = line.match(/^[-*]\s*\*\*(GIVEN|WHEN|THEN|AND)\*\*\s+(.+)$/i);
    if (stepMatch && currentScenario) {
      currentScenario.steps.push({
        keyword: stepMatch[1].toUpperCase(),
        text: stepMatch[2].trim(),
      });
    }
  }

  flushScenario();
  return scenarios;
}

export function renderVisualVerifyScript(scenarios, { specName = "change", driverImport = "./driver.mjs" } = {}) {
  if (!scenarios || scenarios.length === 0) {
    throw new Error("No OpenSpec '#### Scenario:' blocks found to scaffold.");
  }

  const blocks = scenarios
    .map((sc) => {
      const stepComments = sc.steps
        .map((st) => `  // ${st.keyword}: ${st.text}`)
        .join("\n");
      const safeTitle = JSON.stringify(sc.title);
      const safeAc = JSON.stringify(sc.acId);
      const whenStep = sc.steps.find((s) => s.keyword === "WHEN")?.text || sc.title;
      const thenStep = sc.steps.find((s) => s.keyword === "THEN")?.text || sc.title;
      return `  // --- ${sc.acId} [${sc.changeType}] ${sc.requirement || sc.title} ---
${stepComments}
  await driver.step(${safeAc}, ${JSON.stringify(`Verify ${sc.title}`)});
  // TODO: Bind real locator(s) for WHEN: ${whenStep}
  // await driver.type(page.getByLabel("..."), "sample input", ${safeAc}, ${JSON.stringify(whenStep)});
  // await driver.click(page.getByRole("button", { name: "..." }), ${safeAc}, ${JSON.stringify(whenStep)});
  // TODO: Assert THEN: ${thenStep} and capture auto-boxed screenshot:
  // await driver.captureAC(${safeAc}, page.locator("[data-testid='target']"), ${JSON.stringify(thenStep)});`;
    })
    .join("\n\n");

  return `/**
 * Auto-scaffolded Visual Verify Script from OpenSpec (${specName})
 *
 * Run against REAL environment (never mock HTML):
 *   - Deployed domain:
 *       node visual-verify/src/cli.mjs run <this-file> --env-mode deployed --url https://<domain> --storage-state /tmp/auth.json --out-dir ./evidence/${specName}
 *   - FE local + deployed Dev BE:
 *       node visual-verify/src/cli.mjs run <this-file> --env-mode fe-local-be-dev --fe-url http://localhost:5173 --be-url https://<dev-api> --out-dir ./evidence/${specName}
 *   - Full-stack parallel local (FE local + BE local):
 *       node visual-verify/src/cli.mjs run <this-file> --env-mode fullstack-local --fe-url http://localhost:5173 --be-url http://localhost:8080 --out-dir ./evidence/${specName}
 */

export const title = ${JSON.stringify(`OpenSpec Visual Verification: ${specName}`)};

export async function run(page, driver, env) {
  await page.goto(env.feUrl, { waitUntil: "networkidle" });

${blocks}
}
`;
}
