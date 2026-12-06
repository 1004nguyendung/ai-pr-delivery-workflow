# Prompt 02 — OpenSpec Apply & Scoped Implementation / Fix (Step 2)

Use after approving Checkpoint 1:

```text
Approved Checkpoint 1 decisions:
- OpenSpec change (if active): <change-id or none>
- Conflict strategy: <none | rebase/merge base branch first>
- Approved FIX items: <e.g., #1, #2, #4>
- Approved REFUTE items (do NOT edit code for these): <e.g., #3>
- Confirmed AC list: <AC-1..AC-N>

Execute Step 2 of `pr-delivery`:
1. Ensure work is on a dedicated feature/fix branch or worktree (never commit directly to main/develop).
2. Implement strictly within approved scope (rules/engineering-rules.md R3) and check off `[x]` completed tasks in `openspec/changes/<change-id>/tasks.md`.
3. For bug fixes, add a reproducing regression/property test FIRST (confirm FAIL before fix → PASS after).
4. Do NOT commit, push, or reply yet — proceed directly to Step 3 (4 Adversarial Rules & Real-Env Verify Gate).
```
