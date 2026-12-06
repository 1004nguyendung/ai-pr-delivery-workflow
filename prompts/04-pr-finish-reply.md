# Prompt 04 — Commit, Push, Update PR Evidence, Reply & Archive (Step 4–5)

Use only after reviewing and approving Checkpoint 2:

```text
Checkpoint 2 approved. Execute Steps 4 & 5 of `pr-delivery`:
1. Verify `git status` has no untracked/scratch files and stage only intended changes.
2. Commit using the approved Conventional Commit message and push to the PR branch.
3. Create/update the PR description with the `AC Verification & Evidence` table (when visual evidence was recorded, run `pr-delivery upload <evidence-dir> --ticket <KEY> --pr <PR_URL> [--github-auth ~/.pr-delivery-github.auth.json] [--update-pr-body] --cleanup` to auto-upload to both Backlog & GitHub PR and clean local files).
4. Post replies to every handled GitHub review thread via `pr-delivery reply --thread-id <id> --body "<reply>" [--resolve]` (commit SHA for FIX, technical `file:line` rationale for REFUTE).
5. If an OpenSpec change is active and verified/merged, archive it via `pr-delivery openspec archive <change-id> --project .`.
6. Run `pr-delivery log` to record this execution in `~/.pr-delivery-usage-log.md`.
```
