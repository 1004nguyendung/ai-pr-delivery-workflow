# OpenSpec & 3-Tier Visual Verification Rules

- **Version:** `v1.1.0`
- **Loaded At:** Step 1 (Spec/AC Intake) and Step 3 (Verify Gate for Epic, Task, and Bug)

---

## O1. Mandatory OpenSpec Spec-Driven Intake (Step 1)
**OpenSpec (`@fission-ai/openspec`) is a required workflow dependency** for every `task`, `epic`, and behavior-changing `bug`:
1. Check `node bin/pr-delivery.mjs openspec list --project .`. If `openspec/` is missing in the target repo, automatically bootstrap it locally via `node bin/pr-delivery.mjs openspec init-local --project .` (`--tools none` + `.git/info/exclude` — zero team/PR impact).
2. Author/read `proposal.md`, `design.md` (when architectural), `tasks.md`, and delta specs (`specs/**/spec.md`).
3. Map every `#### Scenario:` (`GIVEN / WHEN / THEN`) 1-to-1 to a numbered `AC-1..AC-N`.
4. Run `node bin/pr-delivery.mjs openspec validate <change>` (`--strict`) and pass **before** Checkpoint 1 & implementation.

---

## O2. 3-Tier Verification Strategy (Epic vs Task vs Bug)

| Work Item | Tier 1: Spec Audit (`openspec verify`) | Tier 2: Logic / Unit & Property Tests | Tier 3: Visual Recorded Script (`visual-verify`) |
| :--- | :--- | :--- | :--- |
| **Bug** | Confirm broken scenario in delta spec | **Mandatory:** Regression / property test + invariant proof (fails before fix, passes after) | Record **Before** (repro) & **After** (fixed) video + auto-boxed screenshot on the exact fixed UI area |
| **Task** | Check 100% of `tasks.md` & delta spec scenarios | Unit & integration tests for logic, validation, enums | Scaffold & run Playwright visual verify script covering every `AC-1..N` → video + `[AC-x].png` screenshots + `evidence-table.md` |
| **Epic** | Verify all child changes & cross-module contracts | Full unit/property suite + BE↔FE contract checks | Run end-to-end user journey script → single narrated E2E demo video + full `[AC-1..N]` screenshot gallery for QA/PM |

---

## O3. Visual Recording & Screenshot Quality Standard (Hard Requirements)
Every Frontend / user-facing verification recording generated via `node bin/pr-delivery.mjs verify` **must** satisfy all four readability standards:
1. **Visible Smooth Mouse Cursor & Click Ripple:** Never teleport clicks invisibly. Always use `driver.click()` / `driver.moveTo()` so viewers watch the SVG cursor move smoothly and trigger a click ripple on the target control.
2. **Visible Data Entry:** Never use silent instant `fill()` alone when demonstrating user input. Use `driver.type()` (`pressSequentially` with visible typing delay) so viewers clearly read every entered value.
3. **Clear Step Subtitles:** Every action and assertion must call `driver.step()` / `driver.click()` / `driver.type()` with a concise description displayed in the bottom subtitle bar (`[AC-x · Step N] <clear action>`) and exported to `subtitles.srt`.
4. **Identical Visual Clarity on Screenshots:** Every AC screenshot must be captured via `driver.captureAC()` so the exact DOM `boundingBox()` is framed in red with a compact `[AC-x] ✓` callout badge **and** the bottom subtitle bar remains visible in the image.

---

## O4. Mandatory Real-Environment Topology Rules (Zero Mock HTML Allowed)
**Hard Rule:** PR visual evidence (screenshots & video) **must ALWAYS be recorded directly against the real application domain or real running local servers** — `page.setContent()` or static mock HTML is **strictly forbidden** and blocked by `VisualVerifyDriver.finalize()`.

Choose the exact `--env-mode` required by the change scope:

| Scenario | Mandatory `--env-mode` | Required Running Services | Automated Integrity Guard |
| :--- | :--- | :--- | :--- |
| **Post-deploy / Staging / Production Domain Verification** | `deployed` | Direct access to live domain (`--url https://<domain>`) + `--storage-state` auth session if login-gated | HTTP reachability check + live navigation proof in `network-proof.json` |
| **FE-only change OR Backend already deployed on Dev Server** | `fe-local-be-dev` | **Frontend running locally** on exact port (`--fe-url http://localhost:<port>`) pointing to **deployed Dev Backend** (`--be-url https://<dev-api>`) | Verifies Dev BE reachable + FE local port ready (auto-spawns FE if `--fe-cmd` supplied) |
| **Parallel FE + BE Task / Epic / Bug Fix (BE not yet deployed)** | `fullstack-local` | **BOTH Backend local** (`--be-url http://localhost:<be-port>`) **AND Frontend local** (`--fe-url http://localhost:<fe-port>`) running in parallel | Rejects remote `--be-url`; verifies BOTH ports healthy before launch; **HARD-FAILS** if FE accidentally calls a remote Dev BE instead of local BE (`network-proof.json`) |

Every generated `evidence-table.md` **must** display the **Runtime Environment Proof** header (Mode, Frontend URL, Backend URL, count of verified live API calls, and Origin Integrity status).
