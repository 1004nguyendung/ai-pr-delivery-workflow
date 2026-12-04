# AI PR Delivery Workflow

[![CI](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml)

A reusable **CLI Skill + Prompt Template + Rule System** for end-to-end Pull Request triage, implementation, adversarial self-review, AC-mapped evidence generation, and reviewer reply automation.

Designed to work with **Antigravity CLI (`agy`)**, **Claude Code**, **Cursor**, and **GitHub CLI (`gh`)** across Frontend and Backend repositories.

---

## Packaging & Reusability

- **Packaging formats:** `Web app (local)` (`dashboard/server.mjs` — zero-dependency Local Control Console at `http://127.0.0.1:4310`) + `CLI` (`install.sh`, `scripts/pr-intake-check.sh` / `pr_intake.py`, `scripts/log-run.sh` / `log_run.py`, `scripts/annotate-evidence.py`, `scripts/security-check.sh`, `visual-verify/src/cli.mjs`) + `Prompt template` (`skills/pr-delivery/SKILL.md`, `prompts/*.md`, `rules/*.md`).
- **Zero project lock-in:** Works on any Git + GitHub repository (FE or BE) without embedding proprietary source code or credentials.

---

## Quick Start (3 Steps to Re-run)

### Step 1: Clone the repository
```bash
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
```

### Step 2: Install & verify the CLI skill locally
```bash
chmod +x install.sh scripts/*.sh scripts/*.py
./install.sh
./install.sh --check
```
This safely links `skills/pr-delivery` into `~/.gemini/config/skills/pr-delivery` (Antigravity CLI) and `~/.claude/skills/pr-delivery` (Claude Code) — backing up any existing non-symlink directory instead of deleting it. Use `./install.sh --uninstall` to remove symlinks cleanly.

### Step 3: Run on any PR or Ticket
Run the Step 1 GraphQL PR intake & hard-gate evaluator directly from CLI (supports `--json` and `--strict`):
```bash
./scripts/pr-intake-check.sh <owner>/<repo> <pr_number> --strict
```
Or open your target git repository in your AI CLI and invoke the skill:
```text
Use skill pr-delivery to audit and process PR https://github.com/<org>/<repo>/pull/<number>
```
Or run in read-only audit mode first (stops at Checkpoint 1 without modifying files):
```text
Use skill pr-delivery in audit-only mode for PR https://github.com/<org>/<repo>/pull/<number>
```

### OpenSpec & Real-Environment Playwright Visual Verification (Cursor + Subtitles + Auto-Boxed AC Screenshots + Origin Proof)
Visual evidence **must** run against the real domain or real running local servers (never mock HTML). Three strict `--env-mode` topologies are enforced by `visual-verify/src/env_orchestrator.mjs`:

1. **`deployed`** — Direct access to a live domain (`--url https://<domain>`).
2. **`fe-local-be-dev`** — Backend is already deployed on Dev server; run Frontend locally on its port pointing to Dev BE (`--fe-url http://localhost:5173 --be-url https://<dev-api>`).
3. **`fullstack-local`** — Task/Epic/Bug touches **both FE and BE in parallel**; **both** local Backend and local Frontend must be healthy on their ports (`--fe-url http://localhost:5173 --be-url http://localhost:8080`), and `network-proof.json` hard-fails if FE accidentally calls a remote Dev server.

```bash
cd visual-verify && npm install && npm run setup && cd ..

# (Once per auth-gated domain) Save real browser login session locally (gitignored *.auth.json):
node visual-verify/src/cli.mjs auth-save --url https://dev.example.com/login --out /tmp/dev.auth.json

# 1. Scaffold a visual verify script directly from an OpenSpec delta spec:
node visual-verify/src/cli.mjs scaffold visual-verify/examples/sample-change.spec.md --out /tmp/verify.mjs

# 2. Run against a REAL environment (choose deployed | fe-local-be-dev | fullstack-local):
node visual-verify/src/cli.mjs run /tmp/verify.mjs \
  --env-mode fullstack-local \
  --fe-url http://localhost:5173 --fe-cmd "npm run dev -- --port 5173" --fe-cwd /path/to/fe \
  --be-url http://localhost:8080 --be-cmd "./gradlew bootRun" --be-cwd /path/to/be \
  --storage-state /tmp/dev.auth.json \
  --out-dir ./evidence/my-pr

# 3. Self-test fullstack-local pipeline (spins up real local HTTP FE + real local HTTP BE on live localhost ports):
node visual-verify/src/cli.mjs demo --out-dir /tmp/pr-delivery-visual-demo
```

### Local Control Console (Web UI — Realtime Env, Live SSE Logs, Progress & Evidence Viewer)
Launch the zero-dependency local developer console (binds strictly to `127.0.0.1:4310`):
```bash
node dashboard/server.mjs
# Open http://127.0.0.1:4310
```
- **Realtime Env & Project Profiles:** Manage multiple project profiles (`deployed` / `fe-local-be-dev` / `fullstack-local`), FE/BE ports, start commands, auth `storageState`, and Slack error webhooks in `~/.pr-delivery-config.json` (mode `0600`, outside Git) with live **Ping FE/BE** health pills — no code edits needed.
- **Live Runner & SSE Progress:** Trigger PR Intake, Visual Verify, Security Scan, or Full Test Suite with real-time progress bars, streaming logs, and Stop controls.
- **Visual Evidence Output Viewer:** Play recorded E2E demo videos, inspect auto-boxed `[AC-x]` screenshots in a native modal lightbox, verify `network-proof.json` API calls, and copy `evidence-table.md` in one click.
- **Usage Logs & Metrics:** Real-time KPI summary cards and searchable table backed by `~/.pr-delivery-usage-log.md`.

### Automated Test Suite (36 Unit + Property-Based + HTTP/SSE + CSRF Security Tests)
```bash
python3 -m unittest discover -s tests -v
node --test tests/test_visual_verify.mjs tests/test_dashboard.mjs
```
Verifies GraphQL thread/CI/gate logic, `annotate-evidence.py` geometric canvas bounds (300 randomized trials), `log-run.sh` Markdown table integrity under hostile inputs (200 randomized trials), `security-check.sh --staged`, safe `install.sh` backup behavior, OpenSpec scenario scaffolding, real-environment topology & origin guards, and Local Control Console HTTP/SSE endpoints + path-traversal protection.

---

## End-to-End Workflow (5 Steps + 2 Human Checkpoints)

See full Mermaid diagram and exception branches in [`docs/workflow-diagram.md`](docs/workflow-diagram.md).

1. **Step 1 — Intake, AC Extraction & Triage *(AI)***: Fetches PR diff, CI status, merge conflicts, and all bot/human review comments via `gh`; extracts `AC-1..AC-N`; classifies comments into `FIX` vs `REFUTE` vs `NEEDS_CLARIFICATION`.
2. **🛑 Checkpoint 1 — Human Plan & Triage Approval *(Human)***: AI **must stop before editing any file**. Developer confirms which comments to fix vs refute, and confirms AC checklist.
3. **Step 2 — Scoped Implementation / Fix *(AI)***: Applies approved changes cleanly (in an isolated branch/worktree when appropriate), strictly following `rules/engineering-rules.md`.
4. **Step 3 — Adversarial Self-Review & AC Evidence Verify Gate *(AI)***:
   - Runs project checks (`typecheck`, `lint`, `test`).
   - Runs 3 Adversarial Lenses (`rules/adversarial-review-rules.md`) scoped to PR diff: **100x Faster (Bottleneck)**, **Delete Half (Minimalism)**, and **Bug → Property Test & Implicit Invariants**.
   - Verifies **100% AC Evidence** (`rules/ac-evidence-rules.md`): test/API logs for BE; **annotated screenshots highlighting each `[AC-x]`** for FE (assisted by `scripts/annotate-evidence.py`).
5. **🛑 Checkpoint 2 — Human Evidence & Ship Approval *(Human)***: AI presents diff summary, passing verification logs, AC Evidence table (with FE screenshots), commit message, and drafted reviewer replies. Developer approves before any `git push` or GitHub reply.
6. **Step 4 — Commit, Push, PR Evidence Update & Reply *(AI)***: Commits clean files, pushes, updates PR description with AC Evidence table, and replies to every review thread.
7. **Step 5 — Automated Usage Logging *(CLI Script)***: Calls `scripts/log-run.sh` to append a structured run entry (timestamp, mode, duration, pass/fail status, error note).

---

## Human-in-the-Loop Checkpoints & Error Handling

| Checkpoint / Event | Owner | Why It Stops / What Happens |
| :--- | :--- | :--- |
| **Checkpoint 1** (After Step 1) | Developer / PR Author | Prevents blind fixes on false-positive bot reviews, prevents coding against missing/ambiguous AC, and isolates merge conflicts before edits. |
| **Checkpoint 2** (After Step 3) | Developer / PR Author | Verifies passing tests, 3 Adversarial Lenses report, and mandatory AC Evidence (including annotated FE screenshots) before pushing or replying externally. |
| **Workflow Error / Gate Failure** | Immediate Alert (`stderr` + structured fail log + optional Slack webhook) | Whenever `gh`, `git`, `typecheck`, `lint`, `test`, or `security-check.sh` fails, the workflow **halts immediately**, outputs the exact failing step + command + error log, logs `STATUS=FAIL` via `scripts/log-run.sh`, and optionally notifies a Slack webhook (`WORKFLOW_ERROR_WEBHOOK_URL`) if configured. |

---

## Knowledge Base & Rule Architecture

| File | Loaded At | Purpose |
| :--- | :--- | :--- |
| [`rules/engineering-rules.md`](rules/engineering-rules.md) | Step 1, 2, 4 | Scoped diffs, Fix vs Refute discipline, git/worktree safety, commit & reply standards, zero-secret hygiene. |
| [`rules/adversarial-review-rules.md`](rules/adversarial-review-rules.md) | Step 3 (and `--deep-audit`) | Three adversarial lenses: Performance (`100x faster`), Minimalism (`Delete half`), and Correctness (`Property tests, implicit invariants & counterexamples`). |
| [`rules/ac-evidence-rules.md`](rules/ac-evidence-rules.md) | Step 1, 3, 4 | Hard gate requiring 1-to-1 AC Evidence on every PR and annotated screenshots (`[AC-x]`) on every Frontend PR. |
| [`rules/openspec-verify-rules.md`](rules/openspec-verify-rules.md) | Step 1, 3 | OpenSpec (`GIVEN/WHEN/THEN`) integration, 3-tier Epic/Task/Bug verification matrix, and recorded visual proof standards (cursor + typing + subtitles + DOM-boxed screenshots). |
| [`rules/CHANGELOG.md`](rules/CHANGELOG.md) | All versions | Versioned history of rule updates, bug-driven rule additions, and retired/refined rules. |

---

## Data Security & Compliance

- **No secrets in prompts or git:** Never paste API keys, access tokens, or `.env` values into AI chats or commits. All tools read credentials strictly from local environment variables or OS keyring (`gh auth`).
- **Pre-push security scan:** Run `./scripts/security-check.sh` (full repo) or `./scripts/security-check.sh --staged` (pre-commit staged diff) to verify zero leaked tokens/keys/JWTs or forbidden `.env`/`.pem`/`.key` files.
- **Usage summary metrics:** Run `./scripts/log-run.sh --summary` to aggregate total runs, pass rate, time saved, and automation rate from your local usage log.
- **Separation of public template vs internal logs:** Keep company ticket/PR URLs and internal evidence logs inside company-controlled tools (GitHub org / Drive / Wiki) — never commit proprietary code or customer data to a public template repository.
