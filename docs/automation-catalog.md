# Repetitive Task Automation Catalog (A4)

Catalog of the **10 recurring tasks** in every Pull Request delivery & review-fix cycle, showing what is automated vs retained as human decision gates.

## Summary Metrics

- **Total cataloged repetitive tasks:** `10`
- **Automated by AI + CLI Scripts:** `9 / 10` (**90% automation** — exceeds the 80% standard)
- **Human-only decision tasks retained intentionally:** `1 / 10` (Final business/product trade-off approval at Checkpoints 1 & 2)

## Task-by-Task Breakdown

| # | Repetitive Task in PR Cycle | Automated? | Mechanism / Step | Exception Handling When Data Is Anomalous |
| :-: | :--- | :-: | :--- | :--- |
| 1 | Fetch PR metadata, diff, CI checks, and merge conflict status | **Yes** | Step 1 · AI + `gh pr view / diff / checks` | If `gh` auth/network fails → halt immediately, log `FAIL`, alert developer. |
| 2 | Extract & normalize Acceptance Criteria (`AC-1..N`) from ticket/PR | **Yes** | Step 1 · AI + `rules/ac-evidence-rules.md` | If AC is missing/contradictory → rẽ nhánh **Branch 1** (halt & ask clarification). |
| 3 | Aggregate & classify all bot + human review comments (`FIX` vs `REFUTE`) | **Yes** | Step 1 · AI + `rules/engineering-rules.md` | If comment is false-positive → route to **Refute Path** with code citation instead of blind edit. |
| 4 | Resolve merge conflicts & prepare clean branch/worktree | **Yes** | Step 1–2 · AI + `git` | If conflict affects business logic (not trivial lockfile/import) → isolate in **Branch 2** for human confirmation at Checkpoint 1. |
| 5 | Implement approved code fixes & write regression/property tests | **Yes** | Step 2 · AI + `rules/engineering-rules.md` | If fix requires touching out-of-scope modules → stop & ask approval before expanding scope. |
| 6 | Run adversarial self-review (100x bottleneck, Delete Half minimalism, Invariants/Counterexamples) | **Yes** | Step 3 · AI + `rules/adversarial-review-rules.md` | If a counterexample breaks an invariant → **Branch 3** triggers fix + regression test (max 2 retries, then escalate). |
| 7 | Execute project verification commands (`typecheck`, `lint`, `test`) & secret scan | **Yes** | Step 3 · AI + `scripts/security-check.sh` | On any failure → hard-stop, print exact command/error log, record `STATUS=FAIL` via `scripts/log-run.sh`, optionally ping Slack webhook. |
| 8 | Assemble 1-to-1 AC Evidence table & annotate FE screenshots (`[AC-x]`) | **Yes** | Step 3–4 · AI + `scripts/annotate-evidence.py` | If any AC lacks proof or FE PR lacks annotated screenshot → **Branch 4** hard-blocks Checkpoint 2. |
| 9 | Format Conventional Commit, push branch, update PR summary & reply to every review thread | **Yes** | Step 4 · AI + `gh` + `git` | Never auto-executes without explicit human approval at Checkpoint 2; skips already-resolved threads. |
| 10 | Record structured run metrics (date, task ref, duration, pass/fail) | **Yes (via script)** / Human validates | Step 5 · `scripts/log-run.sh` | If log path is unwritable → outputs warning to `stderr` so run is never silently lost. |

> **Note on Human Governance:** While 9 of 10 execution tasks (90%) are automated end-to-end, **business judgment and final ship sign-off** (Checkpoints 1 & 2) are intentionally preserved for the human developer.
