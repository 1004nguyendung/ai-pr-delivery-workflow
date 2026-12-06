---
description: Shorthand command triggers for pr-delivery workflow with mandatory Phase 0 Read-Only Q&A Gate
---

# PR Delivery Shorthand Triggers (`bug` / `task` / `epic` / `pr` / `qa`)

Whenever the user starts a message with one of these short triggers (or pastes a Backlog/GitHub PR URL with intent to triage, fix, implement, or review):
- `bug <ticket-url | key | text>`
- `task <ticket-url | key | text>`
- `epic <ticket-url | key | text>`
- `pr <github-pr-url | owner/repo#num>` (or `conflict <pr-url>`, `review <pr-url>`)
- `qa <ticket-url | key | pr-url | text>`

**ALWAYS load and follow the `pr-delivery` skill immediately — do NOT ask the user to repeat boilerplate instructions.**

## Non-Negotiable Phase 0 Rule (ALL Types)
1. **Strict Read-Only first (zero code edits):** Fetch the ticket (`pr-delivery ticket <url>`) or PR (`pr-delivery intake <url>`) and read the actual codebase (FE + BE if applicable).
2. **Mandatory Q&A Clarity Gate:** Before Checkpoint 1 or writing any code, check for ambiguity, spec-vs-code contradictions, missing ACs, or edge-case gaps.
   - If any blocker/ambiguity exists → **HALT** and output a compact Q&A table (Option A/B + recommended default) ready to send to PM/PO/QA/Reviewer.
   - If `qa` was invoked → **STOP** right after the Q&A report.
   - If `0 blockers` (or after user confirms defaults / pastes PM answers) → proceed automatically to the type-specific Checkpoint 1 (`bug`, `task`, `epic`, or `pr`).

## Response Language
- Respect `language` in `~/.pr-delivery-config.json` (`"vi"` or `"en"`). If `language` is `"vi"` — or if the user prompt or Backlog ticket is in Vietnamese — write all Phase 0 audit findings, Q&A tables, OpenSpec summaries, and Checkpoint prompts in clear Vietnamese (keeping code identifiers, `file:line` references, and repo commit/PR conventions intact).
