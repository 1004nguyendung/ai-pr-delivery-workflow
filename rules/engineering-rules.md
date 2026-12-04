# Engineering & PR Delivery Rules

- **Version:** `v1.1.0`
- **Loaded At:** Step 1 (Intake & Triage), Step 2 (Implement / Fix), Step 4 (Commit, Push & Reply)

---

## R1. Strict Audit Before Any Edit (No Blind Coding)
- Never edit files, commit, or reply to PR comments before completing **Step 1 (Intake & Triage)** and receiving human approval at **Checkpoint 1**.
- Always verify every review comment against the **actual codebase and git diff** before deciding whether it is valid.
- **Inline Thread Completeness (R1.1):** Never rely solely on `gh pr view` top-level comments. Always fetch inline review threads via `node bin/pr-delivery.mjs intake <owner/repo> <pr_number>` (GraphQL `reviewThreads`) and ignore threads that are already resolved or already answered with a verified fix commit.

## R2. Fix vs Refute Discipline (Stop Endless Bot Review Loops)
- Classify every unresolved review comment (bot or human) into exactly one bucket:
  - **`FIX` (Valid bug / security / correctness / spec gap):** Must be fixed and covered by verification.
  - **`REFUTE` (False positive / misunderstands framework / out-of-scope nit):** Do **not** blindly rewrite working code to appease an automated bot. Draft a concise, polite, evidence-backed technical reply citing file + line + behavior.
  - **`CLARIFY` (Ambiguous requirement / product decision):** Escalate to the developer at Checkpoint 1.
- Never fix only half of the approved items and forget the rest — verify 100% of approved `FIX` items are addressed before Checkpoint 2.

## R3. Scoped Diffs & Conflict Isolation
- Touch only files required by the approved AC checklist and approved `FIX` items. Do not reformat unrelated files or introduce unrequested refactors.
- If the PR branch has merge conflicts with the base branch, isolate conflict resolution first (sync base branch / worktree) and verify tests before stacking new fixes.
- **PR State Guard (R3.1):** Check `state` (`OPEN` vs `MERGED` / `CLOSED`) before evaluating `mergeable`. Already-merged PRs report `mergeable: UNKNOWN` from GitHub API and must not false-trigger the conflict branch during post-merge audits.
- Leave zero untracked scratch files or accidental debug logs in `git status`.

## R4. Complete PR Finish Loop (Commit + Describe + Reply)
- Never report a PR task as "done" while edits remain uncommitted or unpushed (unless in `audit-only` mode or paused at Checkpoint 2).
- Use **Conventional Commits** (`feat(...)`, `fix(...)`, `refactor(...)`, `test(...)`, `chore(...)`) summarizing *what* changed and *why*.
- Reply explicitly to **every** handled review thread (both `FIX` with commit hash/summary and `REFUTE` with technical rationale).

## R5. Security & Secret Hygiene (Zero Tolerance)
- **Never** hardcode, commit, log, or ask the user to paste raw API keys, access tokens, cookies, passwords, or `.env` values into prompts or files.
- Always read credentials from local environment variables or OS keyring (`gh auth`, local `.env` ignored by git).
- Run `node bin/pr-delivery.mjs security --staged .` before pushing changes.
