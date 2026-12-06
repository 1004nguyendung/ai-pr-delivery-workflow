---
name: pr-delivery
description: >-
  End-to-end AI Delivery & PR Review Workflow with 1-word shorthand triggers
  (`bug <url>`, `task <url>`, `epic <url>`, `pr <url>`, `qa <url>`), mandatory
  Phase 0 Strict Read-Only Code Audit & PM/PO/QA Q&A Gate across ALL types,
  OpenSpec spec-driven validation, 2 human checkpoints, 4 Adversarial Review Rules,
  real-environment Visual Verification (video + DOM-boxed AC screenshots), and
  usage logging. Activate immediately whenever user invokes bug/task/epic/pr/qa
  or pastes a Backlog ticket / GitHub PR link.
---

# PR Delivery Workflow (`pr-delivery`)

## Rule & CLI Resolution
Resolve the canonical realpath of this `SKILL.md` first (dereferencing symlinks such as `~/.gemini/config/skills/pr-delivery`), then resolve relative paths from the repository root (`../../rules/`, `../../prompts/`, `../../bin/pr-delivery.mjs`):
- **Phase 0 & Step 1 Rules:** `rules/engineering-rules.md` (R1–R3, R5) + `rules/ac-evidence-rules.md` (E1) + `rules/openspec-verify-rules.md` (O1 when `openspec/` exists)
- **Step 2 Rules:** `rules/engineering-rules.md` (R3, R5)
- **Step 3 Rules:** `rules/adversarial-review-rules.md` (Rules 1–4) + `rules/ac-evidence-rules.md` (E2, E4) + `rules/openspec-verify-rules.md` (O2–O4)
- **Step 4 Rules:** `rules/engineering-rules.md` (R4, R5) + `rules/ac-evidence-rules.md` (E3)

Read the applicable rule files before executing each step.

## Response Language Rule (`VI` / `EN`) — MANDATORY
- **Always honor `[LANGUAGE: vi]` emitted by `pr-delivery ticket` / `pr-delivery intake` AND `language` in `~/.pr-delivery-config.json`.**
- If `language` is `"vi"` — **or** if the user's prompt or Backlog ticket contains Vietnamese — you **MUST** write ALL user-facing chat outputs (**Phase 0 Audit**, **Affected Apps Matrix**, **Root Cause**, **Q&A Table**, **Step 1 OpenSpec Summary**, **Checkpoint 1 & Checkpoint 2 prompts**, follow-up confirmation questions, and **Final Summary**) in **clear, natural Vietnamese** (do NOT reply in English).
- Keep code identifiers, `file:line` paths, OpenSpec structural keywords (`ADDED`/`MODIFIED`/`WHEN`/`THEN`), git commits, and PR descriptions aligned with the target repository's conventions.

---

## Shorthand Command Routing (Zero Boilerplate Prompting)

Users only type **1 keyword + link/key/description**:
- **`bug <ticket-url | key | text>`** → Phase 0 → Root-cause Triage + Failing Regression Test + Fix + Visual Verify + Ship
- **`task <ticket-url | key | text>`** → Phase 0 → OpenSpec `propose`/`validate --strict` + Scoped Code + 4 Adversarial Rules + Visual Verify + Ship & `archive`
- **`epic <ticket-url | key | text>`** → Phase 0 → Wave/Sub-change Decomposition + Independent PRs + 1 Final E2E Visual Verify Demo
- **`pr <PR_URL>`** (or `conflict <PR_URL>` / `review <PR_URL>`) → Phase 0 → `intake` GraphQL → Conflict Isolation / `FIX vs REFUTE` + Verify + Push & Reply
- **`qa <ticket-url | key | pr-url | text>`** → Phase 0 **ONLY** (hard stop after Q&A table; zero code edits)

---

## Phase 0 — Mandatory Strict Read-Only Intake, Code Audit & Q&A Gate *(ALL Types)*

**NEVER modify any file during Phase 0.** Run this gate before EVERY `bug`, `task`, `epic`, `pr`, and `qa`:
1. **Auto-fetch source context (zero manual copy-paste):**
   - For Backlog ticket URL / issue key → run `pr-delivery ticket <URL_OR_KEY>` (reads `BACKLOG_API_KEY` from env or `~/.pr-delivery-config.json`).
   - For GitHub PR URL → run `pr-delivery intake <PR_URL>` plus `gh pr diff`.
   - Always respect **R3.1 (PR State Guard)**: check `state` (`OPEN` vs `MERGED`) before triggering Conflict Branch 2.
2. **Audit against the REAL codebase (Multi-App FE + BE if applicable):**
   - Locate exact files/lines (`file:line`), existing DTOs/schemas, limits, validation rules, permissions, and current UI behavior.
   - Output an explicit **Affected Apps Matrix** identifying every impacted app/portal (e.g. `advertiser`, `publisher`, `admin`, `backend`) — never assume only 1 frontend portal is affected when shared features/contracts touch multiple apps.
3. **Evaluate the Q&A Clarity Gate:**
   - Check for: (a) vague/missing Acceptance Criteria, (b) contradictions between ticket/Figma/reviewer comment and current codebase behavior, (c) unconfirmed edge cases (permissions, empty/error states, limits, race conditions, backward compatibility).
   - **If ANY blocker or ambiguity exists:**
     - **🛑 HARD STOP (Q&A Gate):** Output a compact **Q&A Table** ready to paste directly into Slack / Backlog / PR:
       `| Q# | Severity | Code Reality vs Ticket | Options (A / B) | Recommended Default |`
     - Wait for the user to paste PM/PO/QA answers OR reply `"chốt theo đề xuất"` / `"use defaults"`.
   - **If invoked as `qa <target>`:** Always STOP after printing the Phase 0 Audit + Q&A Table.
   - **If `0 blockers` (or after Q&A is confirmed):** Print `Q&A Gate: Clear (0 blockers)` and proceed directly to **Step 1 (Checkpoint 1)** for the matching type.

---

## Step 1 — Mandatory OpenSpec Proposal, Strict Validation & Checkpoint 1 *(Spec-Driven Lock)*

**OpenSpec (`@fission-ai/openspec`) is a required core dependency of this workflow** for every `task`, `epic`, and any `bug` that changes or clarifies expected behavior (`propose → apply → verify → archive`):

1. **Ensure OpenSpec workspace exists (zero-friction auto-bootstrap):** Run `pr-delivery openspec list --project .`.
   - **If `openspec/` does NOT exist yet in the target repo:** Automatically run **`pr-delivery openspec init-local --project .`** (`--tools none` + hides `openspec/` in `<git-common-dir>/info/exclude` so teammates and `.gitignore` are never affected). Never silently skip OpenSpec on `task`/`epic`.
   - Create/update `openspec/changes/<change-id>/` containing `proposal.md`, `design.md` (if architectural), `specs/<capability>/spec.md` (`ADDED`/`MODIFIED`/`REMOVED` requirements with `#### Scenario:` `WHEN`/`THEN`), and `tasks.md`.
   - Run **`pr-delivery openspec validate <change-id>`** (`openspec validate --strict --no-interactive`) — **must PASS before Checkpoint 1**.
2. **Type-specific Checkpoint 1 deliverables:**
   - **`bug`:** Exact root cause (`file:line`), OpenSpec status (or change proposal if behavior spec changes), exact files to touch, **failing regression/property test** (Rule 3), and real target topology (`deployed` / `fe-local-be-dev` / `fullstack-local`).
   - **`task`:** Validated `openspec/changes/<change-id>/` (`proposal.md` + `specs/**/spec.md` + `tasks.md` passing `openspec validate --strict`) + real target topology.
   - **`epic`:** Decomposed ordered **Waves / independent OpenSpec changes** (Wave 1 Contract/BE → Wave 2 FE → Wave 3 E2E Smoke) so each PR maps 1-to-1 to one validated OpenSpec change.
   - **`pr`:**
     - **Exception Branch 2 (Conflict):** If `OPEN` PR has `MERGE_CONFLICT`, isolate conflict resolution as Task #0 before review fixes.
     - Classify every unresolved GraphQL `reviewThread` into **`FIX`**, **`REFUTE`**, or **`CLARIFY`** with `file:line` citations and neutral draft replies.
3. **🛑 CHECKPOINT 1 (HARD STOP):** Present the concise Plan / OpenSpec Summary / Triage Table and **WAIT for explicit developer approval** before modifying any source code. (In `audit-only` mode, stop here and run Step 5.)

---

## Step 2 — OpenSpec Apply (Scoped Implementation / Fix)
1. Work on a dedicated branch/worktree when implementing `bug`/`task`/`epic` (never commit directly to `main`/`develop`).
2. Follow `openspec/changes/<change-id>/tasks.md` sequentially and check off `[x]` each completed task as you go.
3. For **`bug`**, write the reproducing test FIRST and confirm it **FAILS** before applying the fix, then confirm it **PASSES**.
4. Apply **only** approved scope / `FIX` items (R3). Never hardcode or leak secrets (R5).

---

## Step 3 — OpenSpec Verify, 4 Adversarial Rules & Real-Environment AC Evidence Gate
1. Run project checks (`typecheck`, `lint`, `test` — auto-detect from `package.json`, `Makefile`, `pom.xml`, `build.gradle`, `pyproject.toml`).
2. If an OpenSpec change is active, re-run **`pr-delivery openspec validate <change-id>`** and verify every `tasks.md` item is `[x]` and every `#### Scenario:` in `specs/**/spec.md` is covered.
3. Execute **4 Adversarial Self-Review Rules** (`rules/adversarial-review-rules.md`, default `Scoped PR Mode` unless `--deep-audit` requested):
   - **Rule 1 (`100x faster`):** Hot-path bottlenecks in diff (N+1, O(n²), redundant API fetch/re-render).
   - **Rule 2 (`Delete half`):** Remove dead code, redundant helpers, or over-engineered wrappers added in diff.
   - **Rule 3 (`Bug -> Property Test`):** Lock every bug fix with a reproducing test (FAIL before fix → PASS after) generalized into a property test across boundary/randomized inputs.
   - **Rule 4 (`Implicit Invariants & Counterexamples`):** List 2–5 implicit invariants, hunt null/boundary/concurrency/BE-FE mismatch counterexamples, and halt via Branch 3 if any invariant breaks.
4. Run **1-to-1 AC Evidence Check** (`rules/ac-evidence-rules.md`):
   - **BE/Logic:** Sanitized command/test/API outputs mapped 1-to-1 to every `AC-x`.
   - **FE / Multi-App / Fullstack:** Verify against the **real running environment** (never mock HTML):
     - Scaffold straight from OpenSpec scenarios when active: `pr-delivery openspec scaffold <change-id> --out /tmp/verify.mjs`.
     - For multi-app flows (e.g. `advertiser` + `publisher` + `admin`), pass `--apps advertiser,admin` (strictly errors if an app is unconfigured; never falls back to another portal's port) and use `await driver.switchApp("admin")` inside the verify script to switch portal URL + role `storageState` in one continuous video.
     - Use `--port-policy strict` (default: hard-blocks if another branch/sub-agent occupies the port) or `--port-policy ephemeral` (auto-allocates isolated free ports for parallel sub-agents).
     - Run `pr-delivery verify /tmp/verify.mjs --env-mode <deployed|fe-local-be-dev|fullstack-local> [--apps <csv>] [--port-policy <strict|ephemeral>] [--storage-state /tmp/<app>.auth.json] --require-api-calls --auto-log-task <TASK_REF> --out-dir <evidenceRoot>/<runId>`.
5. Run `pr-delivery security --staged --auto-log-task <TASK_REF> .`.
6. **Exception Handling:**
   - **Branch 3 (Verify/Security Fail):** Halt, log `STATUS=FAIL`, retry fix at most **2 times** within scope, then escalate.
   - **Branch 4 (Missing AC Evidence / FE Screenshot):** **HARD BLOCK** until captured or handed off.
7. **🛑 CHECKPOINT 2 (HARD STOP):** Present Diff Summary, OpenSpec Validation & Tasks Status, Verify Outputs, 4-Rule Audit Report, AC Evidence Table (pointing to Local Control Console `http://127.0.0.1:4310`), Conventional Commit message, and Drafted PR/Backlog Replies. **WAIT for explicit approval (`Ship`).**

---

## Step 4 — Ship PR, Reply & OpenSpec Archive
1. Verify clean `git status` (no scratch/temp scripts or auth files staged).
2. Commit with approved Conventional Commit message and push.
3. Create/update PR with the **AC Verification & Evidence Table** (E3). When visual evidence was recorded locally, run `pr-delivery upload <evidence-dir> --ticket <BACKLOG_KEY> --pr <PR_URL> [--github-auth ~/.pr-delivery-github.auth.json] [--update-pr-body] --cleanup` to automatically upload attachments to Backlog + inline media/evidence table to the GitHub PR and clean up local artifacts.
4. Post replies to every handled GitHub review thread via `pr-delivery reply --thread-id <PRRT_...> --body "<reply>" [--resolve]` (`FIX` with commit SHA; `REFUTE` with technical `file:line` proof).
5. **OpenSpec Archive:** Once verified/merged, run `pr-delivery openspec archive <change-id> --project .` so delta specs merge cleanly into `openspec/specs/` and the change moves to `openspec/changes/archive/`.

---

## Step 5 — Automated Usage Logging
Run `pr-delivery log --task ... --type ... --status ...` to append a structured run record to `~/.pr-delivery-usage-log.md`.
