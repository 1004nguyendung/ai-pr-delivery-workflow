# Workflow Architecture & Exception Branches (A1)

This workflow connects **5 sequential execution steps** with **2 mandatory Human-in-the-Loop checkpoints** and **4 explicit exception branches** for non-standard/anomalous inputs.

## End-to-End Flow Diagram

```mermaid
flowchart TD
    Start([Input: PR URL / Ticket / Local Branch]) --> S1["Step 1 [AI]: Intake, AC Extraction & Review Triage<br/>(Rules: engineering-rules + ac-evidence-rules)"]

    S1 --> B_AC{"Exception Branch 1:<br/>AC missing or ambiguous?"}
    B_AC -- Yes --> HaltAC["Halt & Notify Developer:<br/>List missing AC questions before coding"]
    B_AC -- No --> B_Conflict{"Exception Branch 2:<br/>Git merge conflict detected?"}

    B_Conflict -- Yes --> ConflictPlan["Branch: Isolate conflict resolution<br/>(Sync base branch / worktree plan first)"]
    ConflictPlan --> CP1
    B_Conflict -- No --> CP1

    CP1{"🛑 Checkpoint 1 [HUMAN]:<br/>Approve AC Checklist & Fix vs Refute Table"}
    CP1 -- "Revise scope / Refute false-positive" --> S1
    CP1 -- "Approved (Audit-only ends here)" --> AuditCheck{"Audit-only mode?"}
    AuditCheck -- Yes --> S5
    AuditCheck -- No --> S2

    S2["Step 2 [AI]: Scoped Fix / Implementation<br/>(Worktree / Branch · Rule: engineering-rules)"] --> S3

    S3["Step 3 [AI]: Adversarial Self-Review & Verify Gate<br/>1) Typecheck / Lint / Test<br/>2) 3 Adversarial Lenses (100x, Delete Half, Invariants/Property Test)<br/>3) AC Evidence Check + FE Annotated Screenshots<br/>4) Security Scan"]

    S3 --> B_Fail{"Exception Branch 3:<br/>Tests / Lint / Security fail<br/>or Counterexample breaks logic?"}
    B_Fail -- Yes --> AlertErr["🚨 Alert Error Immediately:<br/>Print failing step + log STATUS=FAIL<br/>(Optional Slack webhook)"]
    AlertErr --> RetryCheck{"Auto-fixable within scope<br/>(max 2 retries)?"}
    RetryCheck -- Yes --> S2
    RetryCheck -- No --> Escalate([Halt & Escalate to Human])

    B_Fail -- No --> B_Ev{"Exception Branch 4:<br/>Missing AC Evidence or<br/>FE Annotated Screenshot?"}
    B_Ev -- Yes --> BlockEv["BLOCK Ship Gate:<br/>Capture/annotate missing [AC-x] evidence"]
    BlockEv --> S3

    B_Ev -- No --> CP2{"🛑 Checkpoint 2 [HUMAN]:<br/>Approve Diff, Verify Logs, AC Evidence<br/>& Drafted Reviewer Replies"}
    CP2 -- "Request adjustment" --> S2
    CP2 -- "Approved to Ship" --> S4

    S4["Step 4 [AI]: Commit, Push, Update PR AC Table<br/>& Post Fix/Refute Replies on GitHub"] --> S5

    S5["Step 5 [CLI]: Append Structured Usage Log<br/>(node bin/pr-delivery.mjs log)"] --> Done([Done])
```

## AI vs Human Responsibility Split

| Step | Actor | Primary Output |
| :--- | :--- | :--- |
| **Step 1: Intake & Triage** | **AI** | AC Checklist (`AC-1..N`), Conflict/CI status, `FIX` vs `REFUTE` comment table |
| **Checkpoint 1** | **Human** | Scope approval & decision on false-positive bot/reviewer comments |
| **Step 2: Scoped Fix / Implement** | **AI** | Minimal, scoped code diff + regression/property tests |
| **Step 3: Adversarial Verify Gate** | **AI** | Green typecheck/lint/test + 3-Lens audit report + AC Evidence & FE annotated screenshots + secret scan |
| **Checkpoint 2** | **Human** | Final review of evidence, diff, commit message, and external replies |
| **Step 4: Ship & Reply** | **AI** | Clean commit, pushed branch, PR AC Evidence table, threaded replies on all comments |
| **Step 5: Usage Logging** | **CLI Script** | Structured log row (timestamp, task type, duration, pass/fail, error details) |

## Exception Branch Specifications

1. **Missing / Ambiguous AC (`Branch 1`):** When a ticket/PR lacks testable Acceptance Criteria, AI must **not** guess requirements. It halts and outputs targeted clarification questions.
2. **Git Merge Conflict (`Branch 2`):** When the PR branch conflicts with the base branch, AI separates conflict resolution into an explicit sub-step before applying review fixes, preventing entangled diffs.
3. **False-Positive Review Comment (`Refute Path` at Step 1 / Checkpoint 1):** Instead of blindly obeying automated review bots (which causes endless fix-break loops), AI verifies each comment against actual code/runtime behavior and drafts evidence-backed technical refutations when the reviewer is wrong.
4. **Verification Failure / Missing Evidence (`Branches 3 & 4`):** If tests/lint/security fail, a counterexample breaks an invariant, or any AC lacks proof (including missing annotated screenshots on FE PRs), the workflow **hard-blocks** shipping, logs `FAIL`, alerts immediately, and caps auto-retries at 2 before escalating to the human developer.
