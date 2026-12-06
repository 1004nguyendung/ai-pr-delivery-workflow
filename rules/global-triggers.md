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

## Mandatory Output Language Rule (VI / EN)
- **ALWAYS check `language` in `~/.pr-delivery-config.json` (and honor `[LANGUAGE: vi]` printed by `pr-delivery ticket` / `pr-delivery intake`).**
- Whenever `language` is `"vi"` — **OR** whenever the user prompt or the Backlog ticket contains Vietnamese — you **MUST** write ALL user-facing chat outputs (**Phase 0 Audit**, **Affected Apps Matrix**, **Root Cause**, **Q&A Table**, **Step 1 OpenSpec Summary**, **Checkpoint 1 & Checkpoint 2 prompts**, follow-up confirmation questions, and **Final Summary**) in **clear, natural Vietnamese**.
- Only keep code symbols, `file:line` paths, OpenSpec spec keywords (`ADDED`/`WHEN`/`THEN`), git commit messages, and PR/Backlog comments aligned with the repository's language convention.

## Non-Negotiable Phase 0 Rule (ALL Types)
1. **Strict Read-Only first (zero code edits):** Fetch the ticket (`pr-delivery ticket <url>`) or PR (`pr-delivery intake <url>`) and read the actual codebase (FE + BE if applicable).
2. **Mandatory Q&A Clarity Gate:** Before Checkpoint 1 or writing any code, check for ambiguity, spec-vs-code contradictions, missing ACs, or edge-case gaps.
   - If any blocker/ambiguity exists → **HALT** and output a compact Q&A table (Option A/B + recommended default) ready to send to PM/PO/QA/Reviewer.
   - If `qa` was invoked → **STOP** right after the Q&A report.
   - If `0 blockers` (or after user confirms defaults / pastes PM answers) → proceed automatically to the type-specific Checkpoint 1 (`bug`, `task`, `epic`, or `pr`).
