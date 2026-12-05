# Prompt 03 — Adversarial Self-Review & AC Evidence Gate (Step 3)

Run before Checkpoint 2 (or standalone as `--deep-audit` on a target module):

```text
Execute Step 3 of `pr-delivery` (Mode: <scoped-pr | deep-audit>):

1. Run project verification commands (`typecheck`, `lint`, `test`) and capture exact results.
2. Apply the 4 Adversarial Self-Review Rules (rules/adversarial-review-rules.md):
   - Rule 1 (100x faster): Top bottleneck in diff/module + fix or verdict.
   - Rule 2 (Delete half): Redundant/over-engineered code pruned without breaking behavior.
   - Rule 3 (Bug -> Property Test): Lock every bug fix with a failing->passing test generalized across randomized/boundary inputs.
   - Rule 4 (Implicit Invariants & Counterexamples): List 2-5 implicit invariants, hunt adversarial counterexamples, and halt via Branch 3 if any invariant breaks.
3. Verify 1-to-1 AC Evidence (rules/ac-evidence-rules.md):
   - Map every AC-x to concrete proof (test/API output for BE; live video + auto DOM-boxed `[AC-x]` screenshots for FE via `node bin/pr-delivery.mjs verify`).
   - If ANY AC lacks evidence, BLOCK and list missing items (Branch 4).
4. Run security scan (`node bin/pr-delivery.mjs security --staged .`).
5. STOP at Checkpoint 2 with: Diff summary + Verify output + 4-Rule audit report + AC Evidence table + Commit message + Drafted reviewer replies.
```
