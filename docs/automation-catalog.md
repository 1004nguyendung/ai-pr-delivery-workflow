# Repetitive Task Automation Catalog (A4)

Catalog of the **10 recurring tasks** in every Bug / Task / Pull Request delivery cycle, distinguishing what is automated via AI + CLI vs retained intentionally as a human decision gate.

## Summary Metrics

- **Total cataloged repetitive tasks:** `10`
- **Automated by AI Skill + Node.js CLI:** `9 / 10` (**90% automation**)
- **Human-only decision gate retained intentionally:** `1 / 10` (Business trade-off & final ship approval at Phase 0 / Checkpoints 1 & 2)

## Task-by-Task Breakdown

| # | Repetitive Task in Delivery Cycle | Automated? | Mechanism / Stage | Exception Handling When Data Is Anomalous |
| :-: | :--- | :-: | :--- | :--- |
| 1 | Fetch Backlog ticket/comments or GitHub PR metadata, diff, CI checks & conflict status | **Yes** | Phase 0 · `pr-delivery ticket` / `pr-delivery intake` | On auth/network/host error → halt immediately with `[ALERT]` (never leaks API key), log `FAIL`. |
| 2 | Audit ticket/PR against real codebase, extract ACs & draft PM/QA Q&A table | **Yes** | Phase 0 · Strict Read-Only (`rules/global-triggers.md`) | If AC is missing or contradicts code → **Branch 1** hard-stops and outputs Option A/B Q&A table. |
| 3 | Aggregate & classify unresolved bot + human PR review threads (`FIX` vs `REFUTE`) | **Yes** | Step 1 · GraphQL `reviewThreads` + `rules/engineering-rules.md` | False-positive comment → routed to **Refute Path** with `file:line` citation instead of blind edit. |
| 4 | Scaffold, strict-validate & archive OpenSpec change (`proposal.md`, `specs/`, `tasks.md`) | **Yes** | Step 1 & 4 · `pr-delivery openspec init-local / validate / archive` | If repo has no `openspec/` → automatically runs `openspec init-local` (`--tools none` + `.git/info/exclude`, zero team/PR impact). |
| 5 | Isolate merge conflicts & apply scoped fixes with reproducing regression/property tests | **Yes** | Step 1–2 · `git` + AI (`rules/engineering-rules.md`) | Business-logic conflict → **Branch 2** isolates Task #0 before review fixes; out-of-scope edits halted. |
| 6 | Execute 4 adversarial self-review rules (100x bottleneck, Delete Half, Bug → Property Test, Implicit Invariants & Counterexamples) | **Yes** | Step 3 · `rules/adversarial-review-rules.md` | Broken invariant / counterexample → **Branch 3** fixes + adds regression/property test (max 2 retries, then escalate). |
| 7 | Run verification suite (`typecheck`, `lint`, `test`) & staged secret/env hygiene scan | **Yes** | Step 3 · `pr-delivery security --staged` | Any test or secret failure → hard-stop, `[ALERT]`, log `STATUS=FAIL`, optional Slack webhook alert. |
| 8 | Record real-environment E2E video (cursor + subtitles), DOM-boxed `[AC-x]` screenshots & `network-proof.json` | **Yes** | Step 3 · `pr-delivery verify` + Local Console (`:4310`) | Missing `[AC-x]` proof or wrong backend API origin → **Branch 4** hard-blocks (`[BLOCKED]`). |
| 9 | Format commit, push branch, update PR AC table, reply to review threads, archive OpenSpec & write usage log | **Yes** | Step 4–5 · `git` + `gh` + `openspec archive` + `pr-delivery log` | Never runs without explicit human `Ship` approval at Checkpoint 2; skips already-resolved threads. |
| 10 | Approve business trade-offs, Q&A answers, scope & final release sign-off | **No (Human Gate)** | Phase 0 · Checkpoint 1 · Checkpoint 2 | Intentionally never automated so humans retain full accountability over product & production decisions. |
