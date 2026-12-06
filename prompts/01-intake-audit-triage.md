# Prompt 01 — Phase 0 Read-Only Q&A Gate, OpenSpec & Triage (Phase 0 + Step 1)

Use this template at the start of any Bug, Task, Epic, or PR (strictly read-only — or just type `bug <url>`, `task <url>`, `epic <url>`, `pr <url>`, `qa <url>`):

```text
Load skill `pr-delivery` (Phase 0 & Step 1 ONLY — STRICT READ-ONLY, do NOT edit any source files).
Target: <Backlog_URL | Issue_Key | PR_URL>
Type: <bug | task | epic | pr | qa>
Mode: <full | audit-only>

Tasks:
1. Auto-fetch context via CLI:
   - Backlog ticket: `node bin/pr-delivery.mjs ticket <BACKLOG_URL | ISSUE_KEY>`
   - GitHub PR: `node bin/pr-delivery.mjs intake <PR_URL>` + `gh pr diff` (respect R3.1 PR State Guard).
2. Audit against the REAL codebase (`file:line`, DTOs, limits, permissions, UI state) and run the **Phase 0 Q&A Clarity Gate**:
   - If ANY ambiguity, missing AC, or code-vs-ticket contradiction exists → HARD STOP with Q&A Table (Option A/B + Recommended Default).
   - If Type is `qa` → STOP right after the Q&A Table.
3. For `task` / `epic` (or behavior-changing `bug`), bootstrap local-only OpenSpec (`node bin/pr-delivery.mjs openspec init-local --project .` if missing), draft `openspec/changes/<change-id>/`, and pass `node bin/pr-delivery.mjs openspec validate <change-id>`.
4. For `pr`, flag any OPEN merge conflict separately (Branch 2) and classify every unresolved GraphQL `reviewThread` as:
   - `FIX` (valid defect/gap)
   - `REFUTE` (false positive — include exact `file:line` & technical counter-argument)
   - `CLARIFY` (needs human product/design decision)
5. STOP at Checkpoint 1 and wait for my approval.
```
