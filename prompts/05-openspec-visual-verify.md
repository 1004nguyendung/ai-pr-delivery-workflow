# Prompt 05 — OpenSpec / Unit-Test to Visual Verify Recording (Step 3)

Use this template to render a Playwright visual verification script from an OpenSpec delta spec (or unit test cases) and generate a cursor+subtitle demo video + auto-boxed AC screenshots:

```text
Load skill `pr-delivery` (Step 3 — Visual Verification Mode) and read `rules/openspec-verify-rules.md`.

Inputs:
- OpenSpec delta spec OR Ticket/Unit test file: <path/to/spec.md or test file>
- Target app URL: <e.g., http://localhost:5173/blocklists>
- Output evidence directory: <e.g., /tmp/evidence/TICKET-123>

Tasks:
1. If an OpenSpec `spec.md` is provided, run:
   `node visual-verify/src/cli.mjs scaffold <spec.md> --out <verify-script.mjs>`
2. Bind real Playwright locators (`getByRole`, `getByLabel`, `getByTestId`) for every AC/Scenario using `VisualVerifyDriver`:
   - `driver.type(...)` for visible character-by-character input
   - `driver.click(...)` for smooth visible cursor movement + click ripple
   - `driver.step(...)` for clear Vietnamese/English subtitle descriptions at every step
   - `driver.captureAC(...)` after each assertion to capture DOM-boxed `[AC-x].png` screenshots with subtitles
3. Run:
   `node visual-verify/src/cli.mjs run <verify-script.mjs> --out-dir <output-dir>`
4. Verify all assertions pass and present the generated `demo.mp4`, `subtitles.srt`, `[AC-x].png` screenshots, and `evidence-table.md` at Checkpoint 2.
```
