/**
 * OpenSpec delta-spec parser & Playwright visual-verify script scaffolder.
 */

export interface OpenSpecStep {
  keyword: string;
  text: string;
}

export interface OpenSpecScenario {
  acId: string;
  changeType: string;
  requirement: string;
  title: string;
  steps: OpenSpecStep[];
  specFile?: string;
}

export function parseOpenSpec(markdown: string): OpenSpecScenario[] {
  const lines = String(markdown || "").split(/\r?\n/);
  const scenarios: OpenSpecScenario[] = [];
  let currentChangeType = "ADDED";
  let currentRequirement = "";
  let currentScenario: OpenSpecScenario | null = null;

  const flush = (): void => {
    if (currentScenario) {
      scenarios.push(currentScenario);
      currentScenario = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    const sec = line.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements/i);
    if (sec) {
      flush();
      currentChangeType = sec[1].toUpperCase();
      continue;
    }
    const req = line.match(/^###\s+Requirement:\s*(.+)$/i);
    if (req) {
      flush();
      currentRequirement = req[1].trim();
      continue;
    }
    const scen = line.match(/^####\s+Scenario:\s*(.+)$/i);
    if (scen) {
      flush();
      currentScenario = {
        acId: `AC-${scenarios.length + 1}`,
        changeType: currentChangeType,
        requirement: currentRequirement,
        title: scen[1].trim(),
        steps: [],
      };
      continue;
    }
    const st = line.match(/^[-*]\s*(?:\*\*)?(GIVEN|WHEN|THEN|AND|BUT):?(?:\*\*)?:?\s+(.+)$/i);
    if (st && currentScenario) {
      currentScenario.steps.push({ keyword: st[1].toUpperCase(), text: st[2].trim() });
    }
  }
  flush();
  return scenarios;
}

export function renderVisualVerifyScript(
  scenarios: OpenSpecScenario[],
  { specName = "change" }: { specName?: string } = {}
): string {
  if (!scenarios || scenarios.length === 0) {
    throw new Error("No OpenSpec '#### Scenario:' blocks found to scaffold.");
  }
  const blocks = scenarios
    .map((sc) => {
      const comments = sc.steps.map((s) => `  // ${s.keyword}: ${s.text}`).join("\n");
      const ac = JSON.stringify(sc.acId);
      const whenStep = sc.steps.find((s) => s.keyword === "WHEN")?.text || sc.title;
      const thenStep = sc.steps.find((s) => s.keyword === "THEN")?.text || sc.title;
      return `  // --- ${sc.acId} [${sc.changeType}] ${sc.requirement || sc.title} ---
${comments}
  await driver.step(${ac}, ${JSON.stringify(`Verify ${sc.title}`)});
  // TODO: Bind real locator(s) for WHEN: ${whenStep}
  // await driver.type(page.getByLabel("..."), "sample input", ${ac}, ${JSON.stringify(whenStep)});
  // await driver.click(page.getByRole("button", { name: "..." }), ${ac}, ${JSON.stringify(whenStep)});
  // TODO: Assert THEN: ${thenStep} and capture DOM-boxed screenshot:
  // await driver.captureAC(${ac}, page.locator("[data-testid='target']"), ${JSON.stringify(thenStep)});`;
    })
    .join("\n\n");

  return `/**
 * Auto-scaffolded Visual Verify Script from OpenSpec (${specName})
 * Run against REAL target environment:
 *   node bin/pr-delivery.mjs verify <this-file> --env-mode <deployed|fe-local-be-dev|fullstack-local> ...
 */

export const title = ${JSON.stringify(`OpenSpec Visual Verification: ${specName}`)};

export async function run(page, driver, env) {
  await page.goto(env.feUrl, { waitUntil: "networkidle" });
  // Multi-app portal switch example (when running with --apps advertiser,publisher,admin):
  // await driver.switchApp("publisher", { routePath: "/dashboard", waitUntil: "networkidle" });

${blocks}
}
`;
}
