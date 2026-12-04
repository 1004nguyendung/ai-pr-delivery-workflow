# Prompt 01 — Intake, AC Extraction & Review Triage (Step 1)

Use this template at the start of any PR or Ticket task (strictly read-only):

```text
Load skill `pr-delivery` (Step 1 only — READ-ONLY, do NOT edit any files).
Target: <PR_URL or Ticket_ID or Branch_Name>
Mode: <full | audit-only>

Tasks:
1. Fetch PR metadata, CI checks, merge conflict status, and all unresolved review comments via `gh`.
2. Extract numbered Acceptance Criteria (`AC-1..AC-N`). If missing/ambiguous, stop and list clarifying questions (Branch 1).
3. Verify each review comment against the actual code/diff and output a table classifying each item as:
   - `FIX` (valid defect/gap)
   - `REFUTE` (false positive — include exact file:line & technical counter-argument)
   - `CLARIFY` (needs human product/design decision)
4. Flag any merge conflict separately (Branch 2).
5. STOP at Checkpoint 1 and wait for my approval.
```
