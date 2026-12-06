# Prompt 04 — Commit, Push, Update PR Evidence, Reply & Archive (Step 4–5)

Use only after reviewing and approving Checkpoint 2:

```text
Checkpoint 2 approved. Execute Steps 4 & 5 of `pr-delivery`:
1. Verify `git status` has no untracked/scratch files and stage only intended changes.
2. Commit using the approved Conventional Commit message and push to the PR branch.
3. Create/update the PR description with the `AC Verification & Evidence` table (including annotated FE screenshots if applicable).
4. Post replies to every handled GitHub review thread via `node bin/pr-delivery.mjs reply --thread-id <id> --body "<reply>"` (commit SHA for FIX, technical `file:line` rationale for REFUTE), and post/draft QA handoff comment for Backlog (`node bin/pr-delivery.mjs ticket <KEY> --comment "<handoff>"`).
5. If an OpenSpec change is active and verified/merged, archive it via `node bin/pr-delivery.mjs openspec archive <change-id> --project .`.
6. Run `node bin/pr-delivery.mjs log` to record this execution in `~/.pr-delivery-usage-log.md`.
```
