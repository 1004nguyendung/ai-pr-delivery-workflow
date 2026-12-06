# Prompt 05 — OpenSpec / Unit-Test to Real-Environment Visual Verify Recording (Step 3)

Use this template to render a Playwright visual verification script from an OpenSpec delta spec (or unit test cases) and record **real-environment** cursor+subtitle video + auto-boxed AC screenshots (**zero mock HTML allowed**):

```text
Load skill `pr-delivery` (Step 3 — Visual Verification Mode) and read `rules/openspec-verify-rules.md` (especially O3 & O4).

Inputs:
- OpenSpec delta spec OR Ticket/Unit test file: <path/to/spec.md or test file>
- Scope: <deployed | fe-local-be-dev | fullstack-local>
  - If FE + BE changed in parallel (BE not yet deployed): MUST use `fullstack-local` (BOTH BE local + FE local running on explicit ports).
  - If BE already deployed to Dev server (only FE local changes): use `fe-local-be-dev` (FE local port -> Dev BE URL).
  - If verifying directly on a deployed domain: use `deployed` (`--url https://<domain>`).
- Target Frontend URL: <https://domain OR http://localhost:<fe-port>>
- Target Backend URL: <https://dev-api OR http://localhost:<be-port>>
- Auth storageState (if domain requires login): <path/to/site.auth.json — create once via `auth-save`>
- Output evidence directory: <e.g., /tmp/evidence/TICKET-123>

Tasks:
1. If an OpenSpec change is active, scaffold directly from the change directory:
   `node bin/pr-delivery.mjs openspec scaffold <change-id> --project . --out <verify-script.mjs>`
   (or for a standalone spec file: `node bin/pr-delivery.mjs scaffold <spec.md> --out <verify-script.mjs>`)
2. Bind real Playwright locators (`getByRole`, `getByLabel`, `getByTestId`) inside `export async function run(page, driver, env)` navigating directly to `env.feUrl` (NEVER `page.setContent()`):
   - `driver.type(...)` for visible character-by-character input
   - `driver.click(...)` for smooth visible cursor movement + click ripple
   - `driver.step(...)` for clear step subtitles
   - `driver.captureAC(...)` after each real assertion for DOM-boxed `[AC-x].png` screenshots with subtitles
3. Run against the real environment:
   `node bin/pr-delivery.mjs verify <verify-script.mjs> --env-mode <mode> --fe-url <FE_URL> --be-url <BE_URL> [--storage-state <auth.json>] --require-api-calls --out-dir <output-dir>`
4. Confirm `network-proof.json` shows real API calls to the expected Backend origin (zero origin mismatch, zero 5xx) and present `demo.mp4`/`demo.webm`, `subtitles.srt`, `[AC-x].png`, `network-proof.json`, and `evidence-table.md` at Checkpoint 2.
```
