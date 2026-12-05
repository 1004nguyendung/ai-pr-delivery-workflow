---
name: pr-delivery
description: >-
  End-to-end AI Delivery & PR Review Workflow with 1-word shorthand triggers
  (`bug <url>`, `task <url>`, `epic <url>`, `pr <url>`, `qa <url>`), mandatory
  Phase 0 Strict Read-Only Code Audit & PM/PO/QA Q&A Gate across ALL types,
  OpenSpec spec-driven validation, 2 human checkpoints, 3 Adversarial Lenses,
  real-environment Visual Verification (video + DOM-boxed AC screenshots), and
  usage logging. Activate immediately whenever user invokes bug/task/epic/pr/qa
  or pastes a Backlog ticket / GitHub PR link.
---

# PR Delivery Workflow (`pr-delivery`)

## Rule & CLI Resolution
Resolve relative paths from this skill's repository root (`../../rules/`, `../../prompts/`, `../../bin/pr-delivery.mjs`):
- **Phase 0 & Step 1 Rules:** `rules/engineering-rules.md` (R1–R3, R5) + `rules/ac-evidence-rules.md` (E1) + `rules/openspec-verify-rules.md` (O1 when `openspec/` exists)
- **Step 2 Rules:** `rules/engineering-rules.md` (R3, R5)
- **Step 3 Rules:** `rules/adversarial-review-rules.md` (Lenses 1–3) + `rules/ac-evidence-rules.md` (E2, E4) + `rules/openspec-verify-rules.md` (O2–O3)
- **Step 4 Rules:** `rules/engineering-rules.md` (R4, R5) + `rules/ac-evidence-rules.md` (E3)

Read the applicable rule files before executing each step.

---

## Shorthand Command Routing (Zero Boilerplate Prompting)

Users only type **1 keyword + link/key/description**:
- **`bug <ticket-url | key | text>`** → Phase 0 → Root-cause Triage + Failing Regression Test + Fix + Visual Verify + Ship
- **`task <ticket-url | key | text>`** → Phase 0 → OpenSpec `propose`/`validate --strict` + Scoped Code + 3 Lenses + Visual Verify + Ship & `archive`
- **`epic <ticket-url | key | text>`** → Phase 0 → Wave/Sub-change Decomposition + Independent PRs + 1 Final E2E Visual Verify Demo
- **`pr <PR_URL>`** (or `conflict <PR_URL>` / `review <PR_URL>`) → Phase 0 → `intake` GraphQL → Conflict Isolation / `FIX vs REFUTE` + Verify + Push & Reply
- **`qa <ticket-url | key | pr-url | text>`** → Phase 0 **ONLY** (hard stop after Q&A table; zero code edits)

---

## Phase 0 — Mandatory Strict Read-Only Intake, Code Audit & Q&A Gate *(ALL Types)*

**NEVER modify any file during Phase 0.** Run this gate before EVERY `bug`, `task`, `epic`, `pr`, and `qa`:
1. **Auto-fetch source context (zero manual copy-paste):**
   - For Backlog ticket URL / issue key → run `node <repo>/bin/pr-delivery.mjs ticket <URL_OR_KEY>` (reads `BACKLOG_API_KEY` from env or `~/.pr-delivery-config.json`).
   - For GitHub PR URL → run `node <repo>/bin/pr-delivery.mjs intake <PR_URL>` plus `gh pr diff`.
   - Always respect **R3.1 (PR State Guard)**: check `state` (`OPEN` vs `MERGED`) before triggering Conflict Branch 2.
2. **Audit against the REAL codebase (FE + BE if applicable):**
   - Locate exact files/lines (`file:line`), existing DTOs/schemas, limits, validation rules, permissions, and current UI behavior.
   - Determine layer ownership: `FE only`, `BE only`, or `FE + BE (Fullstack)`.
3. **Evaluate the Q&A Clarity Gate:**
   - Check for: (a) vague/missing Acceptance Criteria, (b) contradictions between ticket/Figma/reviewer comment and current codebase behavior, (c) unconfirmed edge cases (permissions, empty/error states, limits, race conditions, backward compatibility).
   - **If ANY blocker or ambiguity exists:**
     - **🛑 HARD STOP (Q&A Gate):** Output a compact **Q&A Table** ready to paste directly into Slack / Backlog / PR:
       `| Q# | Severity | Code Reality vs Ticket | Options (A / B) | Recommended Default |`
     - Wait for the user to paste PM/PO/QA answers OR reply `"chốt theo đề xuất"` / `"use defaults"`.
   - **If invoked as `qa <target>`:** Always STOP after printing the Phase 0 Audit + Q&A Table.
   - **If `0 blockers` (or after Q&A is confirmed):** Print `Q&A Gate: Clear (0 blockers)` and proceed directly to **Step 1 (Checkpoint 1)** for the matching type.

---

## Step 1 — Type-Specific Plan & Checkpoint 1 *(Still Read-Only)*

- **`bug`:** Pinpoint exact root cause (`file:line`), exact files to touch, the **failing regression/property test** (Lens 3) that reproduces the bug, and the real verification topology (`deployed`, `fe-local-be-dev`, or `fullstack-local`).
- **`task`:** If repo uses OpenSpec (`node <repo>/bin/pr-delivery.mjs openspec list --project .`), draft `openspec/changes/<change-id>/` (`proposal.md`, `specs/**/spec.md` with `WHEN/THEN` scenarios, `tasks.md`) and validate via `node <repo>/bin/pr-delivery.mjs openspec validate <change-id>`. Otherwise extract explicit `AC-1..AC-N`.
- **`epic`:** Decompose into ordered **Waves / independent OpenSpec changes** (Wave 1 Contract/BE → Wave 2 FE → Wave 3 E2E Smoke) so every PR stays small and reviewable.
- **`pr`:**
  - **Exception Branch 2 (Conflict):** If `OPEN` PR has `MERGE_CONFLICT`, isolate conflict resolution as Task #0 before any review fixes.
  - Classify every unresolved GraphQL `reviewThread` (bot & human) into **`FIX`**, **`REFUTE`**, or **`CLARIFY`** with `file:line` citations and drafted neutral replies.
- **🛑 CHECKPOINT 1 (HARD STOP):** Present the concise Plan / Triage Table and **WAIT for explicit developer approval** before modifying any code. (In `audit-only` mode, stop here and run Step 5.)

---

## Step 2 — Scoped Implementation / Fix
1. Work on a dedicated branch/worktree when implementing a new `bug`/`task`/`epic` (never commit directly to `main`/`develop`).
2. For **`bug`**, write the reproducing test FIRST and confirm it **FAILS** before applying the fix, then confirm it **PASSES**.
3. Apply **only** the approved scope / `FIX` items (R3). Never hardcode or leak secrets (R5).

---

## Step 3 — Adversarial Self-Review & Real-Environment AC Evidence Gate
1. Run project checks (`typecheck`, `lint`, `test` — auto-detect from `package.json`, `Makefile`, `pom.xml`, `build.gradle`, `pyproject.toml`).
2. Execute **3 Adversarial Lenses** (`rules/adversarial-review-rules.md`, default `Scoped PR Mode` unless `--deep-audit` requested):
   - **Lens 1 (`100x faster`):** Hot-path bottlenecks in diff (N+1, O(n²), redundant API fetch/re-render).
   - **Lens 2 (`Delete half`):** Remove dead code, redundant helpers, or over-engineered wrappers added in diff.
   - **Lens 3 (`Invariants & Property Test`):** List 2–5 implicit invariants, hunt boundary/null/concurrency counterexamples, verify regression test coverage.
3. Run **1-to-1 AC Evidence Check** (`rules/ac-evidence-rules.md`):
   - **BE/Logic:** Sanitized command/test/API outputs mapped 1-to-1 to every `AC-x`.
   - **FE / Fullstack:** Verify against the **real running environment** (never mock HTML):
     - Scaffold from OpenSpec when present: `node <repo>/bin/pr-delivery.mjs openspec scaffold <change-id> --out /tmp/verify.mjs`.
     - Run `node <repo>/bin/pr-delivery.mjs verify /tmp/verify.mjs --env-mode <deployed|fe-local-be-dev|fullstack-local> [--storage-state /tmp/<app>.auth.json] --require-api-calls --out-dir <evidenceRoot>/<runId>`.
4. Run `node <repo>/bin/pr-delivery.mjs security --staged .`.
5. **Exception Handling:**
   - **Branch 3 (Verify/Security Fail):** Halt, log `STATUS=FAIL`, retry fix at most **2 times** within scope, then escalate.
   - **Branch 4 (Missing AC Evidence / FE Screenshot):** **HARD BLOCK** until captured or handed off.
6. **🛑 CHECKPOINT 2 (HARD STOP):** Present Diff Summary, Verify Outputs, 3-Lens Report, AC Evidence Table (pointing to Local Control Console `http://127.0.0.1:4310`), Conventional Commit message, and Drafted PR/Backlog Replies. **WAIT for explicit approval (`Ship`).**

---

## Step 4 — Commit, Push, Update PR Evidence & Reply
1. Verify clean `git status` (no scratch/temp scripts or auth files staged).
2. Commit with approved Conventional Commit message and push.
3. Create/update PR with the **AC Verification & Evidence Table** (E3).
4. Post replies to every handled GitHub review thread (`FIX` with commit SHA; `REFUTE` with technical `file:line` proof) and draft concise QA handoff comment for Backlog.
5. Archive completed OpenSpec changes (`npx openspec archive <change-id>`).

---

## Step 5 — Automated Usage Logging
Run `node <repo>/bin/pr-delivery.mjs log --task ... --type ... --status ...` to append a structured run record to `~/.pr-delivery-usage-log.md`.
