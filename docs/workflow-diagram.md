# Workflow Architecture & Exception Branches (A1)

This workflow connects **Phase 0 (Strict Read-Only Q&A Gate) + 5 execution steps** with **OpenSpec lifecycle integration**, **2 mandatory Human-in-the-Loop checkpoints**, and **4 explicit exception branches** for non-standard inputs.

## End-to-End Flow Diagram

```mermaid
flowchart TD
    Start(["Input: bug / task / epic / pr / qa + URL"]) --> P0["Phase 0 [AI · Strict Read-Only]:<br/>Auto-fetch Ticket (Backlog API) or PR (GraphQL)<br/>+ Audit Real Codebase (FE/BE) + Q&A Clarity Gate"]

    P0 --> B_AC{"Exception Branch 1:<br/>Ambiguous AC or Spec-vs-Code Gap?"}
    B_AC -- Yes --> HaltAC["🛑 Halt & Output Q&A Table:<br/>Option A/B + Recommended Default for PM/QA"]
    HaltAC -- "Confirmed" --> QAOnly
    B_AC -- No --> QAOnly{"Invoked as 'qa' only?"}
    QAOnly -- Yes --> Done
    QAOnly -- No --> S1["Step 1 [AI]: OpenSpec Propose & validate --strict<br/>(or Root Cause / PR Triage FIX vs REFUTE)"]

    S1 --> B_Conflict{"Exception Branch 2:<br/>OPEN PR has Merge Conflict?"}
    B_Conflict -- Yes --> ConflictPlan["Branch: Isolate conflict resolution<br/>as Task #0 before review fixes"]
    ConflictPlan --> CP1
    B_Conflict -- No --> CP1

    CP1{"🛑 Checkpoint 1 [HUMAN]:<br/>Approve OpenSpec / Plan / Fix vs Refute Table"}
    CP1 -- "Revise scope" --> S1
    CP1 -- "Approved" --> AuditCheck{"Audit-only mode?"}
    AuditCheck -- Yes --> S5
    AuditCheck -- No --> S2

    S2["Step 2 [AI]: OpenSpec Apply & Scoped Fix<br/>(Dedicated Branch + Failing->Passing Regression Test)"] --> S3

    S3["Step 3 [AI]: OpenSpec Verify & Real-Env Evidence Gate<br/>1) Typecheck / Lint / Test + openspec validate --strict<br/>2) 4 Adversarial Rules (100x, Delete Half, Property Test, Invariants)<br/>3) Real-Env Playwright Video + DOM-Boxed [AC-x] + Network Proof<br/>4) Security Scan (--staged)"]

    S3 --> B_Fail{"Exception Branch 3:<br/>Verify / Security fail or<br/>Counterexample breaks invariant?"}
    B_Fail -- Yes --> AlertErr["🚨 Alert Error Immediately ([ALERT]):<br/>Log STATUS=FAIL + Optional Slack Webhook"]
    AlertErr --> RetryCheck{"Auto-fixable within scope<br/>(max 2 retries)?"}
    RetryCheck -- Yes --> S2
    RetryCheck -- No --> Escalate([Halt & Escalate to Human])

    B_Fail -- No --> B_Ev{"Exception Branch 4:<br/>Missing AC Evidence / FE Screenshot<br/>or Wrong Backend Origin?"}
    B_Ev -- Yes --> BlockEv["BLOCK Ship Gate ([BLOCKED]):<br/>Fix target origin / capture missing [AC-x]"]
    BlockEv --> S3

    B_Ev -- No --> CP2{"🛑 Checkpoint 2 [HUMAN]:<br/>Review Video + AC Board (127.0.0.1:4310),<br/>Diff & Drafted Replies"}
    CP2 -- "Request adjustment" --> S2
    CP2 -- "Approved (Ship)" --> S4

    S4["Step 4 [AI]: Commit, Push, Update PR Evidence,<br/>Post Thread Replies & OpenSpec Archive"] --> S5

    S5["Step 5 [CLI]: Append Structured Usage Log<br/>(node bin/pr-delivery.mjs log)"] --> Done([Done])
```

## AI vs Human Responsibility Split

| Stage | Actor | Primary Output |
| :--- | :--- | :--- |
| **Phase 0: Strict Read-Only Audit & Q&A** | **AI** | Ticket/PR intake + `file:line` codebase check + Q&A table (Option A/B + default) |
| **Step 1: OpenSpec Propose / PR Triage** | **AI** | Validated `openspec/changes/<id>` (or `AC-1..N`), conflict status, `FIX` vs `REFUTE` table |
| **Checkpoint 1** | **Human** | Scope approval & decision on Q&A / false-positive review comments |
| **Step 2: OpenSpec Apply / Scoped Fix** | **AI** | Minimal scoped code diff + reproducing regression/property tests |
| **Step 3: Verify & Visual Evidence Gate** | **AI** | Green tests + 4-Rule audit report + Real-env Video/Screenshots + `network-proof.json` + security scan |
| **Checkpoint 2** | **Human** | Final review of evidence on Local Console (`127.0.0.1:4310`), diff, and replies |
| **Step 4: Ship, Reply & Archive** | **AI** | Clean commit, pushed PR with AC table, threaded replies, `openspec archive` |
| **Step 5: Usage Logging** | **CLI** | Structured log row (`~/.pr-delivery-usage-log.md`) + KPI aggregation |

## Exception Branch Specifications

1. **Missing / Ambiguous AC (`Branch 1` — Phase 0):** AI never guesses requirements; it stops in Strict Read-Only mode and outputs targeted Option A/B questions with recommended defaults for PM/QA.
2. **Git Merge Conflict (`Branch 2`):** When an `OPEN` PR conflicts with its base branch (`R3.1` ignores already-merged PRs), AI isolates conflict resolution as Task #0 before applying review fixes.
3. **False-Positive Review Comment (`Refute Path`):** AI verifies each review comment against real code and drafts neutral, `file:line`-backed refutations instead of blindly triggering multi-round bot loops.
4. **Verification / Origin / Evidence Failure (`Branches 3 & 4`):** Any failing test/security check, missing FE `[AC-x]` screenshot, or wrong backend API origin hard-blocks shipping, prints `[ALERT]`/`[BLOCKED]`, logs `STATUS=FAIL`, and caps auto-retries at 2 before escalating.
