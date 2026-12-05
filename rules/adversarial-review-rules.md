# Adversarial Self-Review Rules (4 Engineering Guards)

- **Version:** `v2.2.0`
- **Loaded At:** Step 3 (Self-Review & Verify Gate) — and on-demand via `--deep-audit`

> **Purpose:** Prevent "it compiles so ship it" complacency by forcing the AI to stress-test its own diff against **4 strict engineering rules** before Checkpoint 2.

---

## Execution Modes (Safety Boundary)

| Mode | Trigger | Scope | Allowed Actions |
| :--- | :--- | :--- | :--- |
| **Scoped PR Mode (Default)** | Every PR at Step 3 | Strictly limited to **files & symbols touched by the PR diff** | Auto-simplify redundant diff code, add targeted regression/property tests, flag hot-path bottlenecks. Never delete unrelated modules. |
| **Deep Audit Mode (`--deep-audit`)** | Explicitly invoked for refactoring, performance tuning, or hard bugs | Target module / feature directory | Produce a prioritized **Audit Report + Deletion/Benchmark/Test Plan** for human approval first. No unapproved mass deletions. |

---

## Rule 1 — "Make This 100x Faster" (Performance & Bottleneck Guard)
Inspect every hot path introduced or modified in the diff and answer:
1. **Database / API / I/O:** Any N+1 query, sequential awaits that can run concurrently, missing pagination/limit, redundant network fetch, or over-fetched payload?
2. **Algorithmic complexity:** Any nested loop (`O(n^2)`+) over unbounded lists, repeated sorting/filtering inside render loops, or unnecessary deep cloning?
3. **Frontend rendering (FE PRs):** Any avoidable full-list re-render, unstable callback/object props breaking memoization, heavy synchronous work on main thread, or layout thrashing?
4. **Action:** Report the top bottleneck found (or explicitly state `No material bottleneck in PR diff` with justification). Fix low-risk high-impact bottlenecks immediately; flag architectural bottlenecks at Checkpoint 2.

---

## Rule 2 — "Delete Half the Codebase Without Breaking Anything" (Minimalism & Dead-Code Guard)
Attack the PR diff for bloat and AI over-engineering:
1. **Dead / redundant code:** Unused variables, unreachable branches, duplicate helpers already existing in shared utils, redundant defensive wrappers that obscure real errors.
2. **Premature abstraction:** Single-use wrappers, overly generic factories, unnecessary intermediate DTOs/state mirrors, or speculative config flags not required by any AC.
3. **Diff minimalism:** Can the same behavior be expressed in 30–50% fewer lines with *higher* clarity and *zero* loss of safety?
4. **Action:** Prune unnecessary code introduced in the PR diff before Checkpoint 2 and verify all tests remain green.

---

## Rule 3 — "Turn Every Bug Into a Property Test" (Regression & Property-Test Lock)
Mandatory for **every bug fix** and any PR touching parsing, validation, formatting, state transitions, or quota/money math:
1. **Reproduce before fixing:** Write a test that reproduces the exact failure class and confirm it **FAILS before the fix** and **PASSES after**.
2. **Generalize to a property test:** Instead of testing only 1 hardcoded example, assert the underlying invariant across a wide sweep of generated/randomized inputs (e.g. 100–200 combinations of states, delimiters, Unicode, boundary numbers, nulls).
3. **Action:** Refuse to advance past Step 3 if a bug fix has zero automated test locking it down.

---

## Rule 4 — "Find All Implicit Invariants & Hunt Counterexamples" (Logic & Boundary Audit)
Mandatory for **every task, feature, and bug fix** touching business logic, permissions, limits, state machines, or cross-stack contracts:
1. **List Implicit Invariants:** Write down 2–5 properties that **must always hold** regardless of input ordering, retries, or edge cases (e.g. *idempotency*, *monotonic limits*, *enum exhaustiveness*, *no cross-tenant leakage*, *atomic rollback*, *non-negative balances*).
2. **Hunt Counterexamples:** Actively try to break the implementation with adversarial inputs:
   - Empty / `null` / `undefined` / whitespace / boundary values (`0`, `-1`, `max`, `max+1`)
   - Duplicate entries, out-of-order updates, concurrent edits / race conditions, stale state
   - Invalid enum values, mismatched BE/FE status codes, partial failures
   - **Cross-stack & No-op Sync Guard:** Verify BE↔FE enum/badge/limit mappings stay 100% aligned, and verify no-op edits do not enqueue unnecessary external sync jobs.
3. **Action:** If a counterexample breaks an invariant → **halt Checkpoint 2 (Branch 3)**, fix the root cause, and encode the counterexample as a permanent test case under Rule 3.
