---
name: pr-delivery
description: >-
  End-to-end AI Pull Request Review, Fix & Delivery Workflow with 2 human
  checkpoints, 3 Adversarial Engineering Lenses (100x faster, Delete half,
  Property tests & implicit invariants), mandatory 1-to-1 AC Evidence (including
  annotated screenshots for Frontend PRs), and automated usage logging. Use when
  auditing, fixing, verifying, or finishing a GitHub PR or implementing a ticket.
---

# PR Delivery Workflow (`pr-delivery`)

## Rule & Prompt Resolution
Resolve relative paths from this skill's repository root (`../../rules/`, `../../prompts/`, `../../bin/pr-delivery.mjs`):
- **Step 1 Rules:** `rules/engineering-rules.md` (R1–R3, R5) + `rules/ac-evidence-rules.md` (E1) + `rules/openspec-verify-rules.md` (O1 when `openspec/` exists)
- **Step 2 Rules:** `rules/engineering-rules.md` (R3, R5)
- **Step 3 Rules:** `rules/adversarial-review-rules.md` (Lenses 1–3) + `rules/ac-evidence-rules.md` (E2, E4) + `rules/openspec-verify-rules.md` (O2–O3)
- **Step 4 Rules:** `rules/engineering-rules.md` (R4, R5) + `rules/ac-evidence-rules.md` (E3)

Read the applicable rule files before executing each step.

---

## Execution Protocol (5 Steps + 2 Mandatory Checkpoints)

### Step 1 — Intake, OpenSpec Contract & Review Triage *(Read-Only)*
1. **If building a new feature/task/bug in an OpenSpec-enabled repo** (check `node bin/pr-delivery.mjs openspec list --project .`):
   - Inspect/create `openspec/changes/<change-id>/` (`proposal.md`, `design.md`, `specs/**/spec.md`, `tasks.md`) via OpenSpec (`npx openspec`).
   - Run `node bin/pr-delivery.mjs openspec validate <change-id>` (`openspec validate --strict`) to lock the spec before coding.
2. **If auditing/fixing an existing PR:** Run `node bin/pr-delivery.mjs intake <PR_URL>` (uses GitHub GraphQL `reviewThreads` + CI `statusCheckRollup`) plus `gh pr diff`.
   - Always respect **R3.1 (PR State Guard)**: check `state` (`OPEN` vs `MERGED`) before triggering Conflict Branch 2.
2. Extract Acceptance Criteria (`AC-1..AC-N`).
   - **Exception Branch 1:** If AC is missing or ambiguous, draft proposed testable ACs and halt for confirmation.
3. Check for merge conflicts.
   - **Exception Branch 2:** If conflicts exist, isolate conflict resolution as Task #0 before review fixes.
4. Inspect every unresolved review comment (bot & human) against the actual code and classify into **`FIX`**, **`REFUTE`**, or **`CLARIFY`** with file/line citations.
5. **🛑 CHECKPOINT 1 (HARD STOP):** Present the concise Triage Report (AC Checklist, Conflict/CI Status, Fix vs Refute Table) and **WAIT for explicit developer approval** before modifying any file.
   - If invoked in **`audit-only` / dry-run mode**, stop after Checkpoint 1 report and execute **Step 5 (Log Run)**.

### Step 2 — Scoped Implementation / Fix
1. Apply **only** the approved `FIX` items and AC tasks (use a dedicated branch/worktree if requested or when isolating from dirty workspace).
2. Write regression/property tests for every bug fix.
3. Keep changes strictly scoped (R3). Never paste or hardcode secrets (R5).

### Step 3 — Adversarial Self-Review & AC Evidence Verify Gate
1. Run project verification commands (`typecheck`, `lint`, `test` — auto-detect from `package.json`, `Makefile`, `pom.xml`, `build.gradle`, `pyproject.toml`, etc.).
2. Execute **3 Adversarial Lenses** (`rules/adversarial-review-rules.md`, default `Scoped PR Mode` unless `--deep-audit` was explicitly requested):
   - **Lens 1 (`100x faster`):** Identify top hot-path bottleneck in diff (N+1, O(n²), redundant fetch/re-render).
   - **Lens 2 (`Delete half`):** Prune dead code, redundant helpers, or over-engineered wrappers added in the diff.
   - **Lens 3 (`Invariants & Property Test`):** List 2–5 implicit invariants, hunt counterexamples (null/boundary/concurrency/enum/limit), and verify regression/property test coverage.
3. Run **AC Evidence Check** (`rules/ac-evidence-rules.md`):
   - **BE/Logic PR:** Collect sanitized command/test/API outputs mapped 1-to-1 to every `AC-x`.
   - **FE PR:** Verify every UI `AC-x` has an **annotated screenshot** boxing `[AC-1]`, `[AC-2]`, etc. captured against the **real target environment**:
     - If an OpenSpec change exists, scaffold straight from `openspec/changes/<change-id>/specs/` via `node bin/pr-delivery.mjs openspec scaffold <change-id> --out /tmp/verify.mjs`.
     - Run `node bin/pr-delivery.mjs verify /tmp/verify.mjs --env-mode <deployed|fe-local-be-dev|fullstack-local> ...` (video with smooth cursor + typing + subtitles + auto DOM-boxed `[AC-x].png` + `evidence-meta.json` + `network-proof.json` + `evidence-table.md`).
4. Run security scan (`node bin/pr-delivery.mjs security --staged .`).
5. **Exception Handling:**
   - **Exception Branch 3 (Verify/Security Fail or Counterexample Found):** Halt immediately, report exact failing step & error output, record `STATUS=FAIL` via `node bin/pr-delivery.mjs log`, retry fix at most **2 times** within scope, then escalate to human.
   - **Exception Branch 4 (Missing AC Evidence / Missing FE Annotated Screenshot):** **HARD BLOCK** — do not proceed to Step 4 until evidence is attached or explicitly handed off to developer for local capture.
6. **🛑 CHECKPOINT 2 (HARD STOP):** Present Diff Summary, Verify Outputs, 3-Lens Report, AC Evidence Table (with FE screenshot status), Conventional Commit message, and Drafted Replies for every review thread. **WAIT for explicit developer approval** before committing/pushing/replying.

### Step 4 — Commit, Push, Update PR Evidence & Reply
1. Stage only intended files (`git status` must be clean of scratch files).
2. Commit with approved Conventional Commit message and push.
3. Update PR description with the **AC Verification & Evidence Table** (E3).
4. Post replies to every handled GitHub review thread (both `FIX` with commit reference and `REFUTE` with technical evidence).
5. If an OpenSpec change was completed and verified, archive it (`npx openspec archive <change-id>`) so delta specs merge into `openspec/specs/`.

### Step 5 — Automated Usage Logging
Run `node bin/pr-delivery.mjs log --task ... --type ... --status ...` to append a structured run record (timestamp, sanitized task ref, mode, duration, automated steps count, status, error note).
