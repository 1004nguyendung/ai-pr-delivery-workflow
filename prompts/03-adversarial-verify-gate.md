# Prompt 03 — Adversarial Self-Review & AC Evidence Gate (Step 3)

Run before Checkpoint 2 (or standalone as `--deep-audit` on a target module):

```text
Execute Step 3 of `pr-delivery` (Mode: <scoped-pr | deep-audit>):

1. Run project verification commands (`typecheck`, `lint`, `test`) and capture exact results.
2. Apply the 3 Adversarial Lenses (rules/adversarial-review-rules.md):
   - Lens 1 (100x faster): Top bottleneck in diff/module + fix or verdict.
   - Lens 2 (Delete half): Redundant/over-engineered code pruned without breaking behavior.
   - Lens 3 (Invariants & Property Tests): List 2-5 implicit invariants, test counterexamples, confirm regression/property tests exist.
3. Verify 1-to-1 AC Evidence (rules/ac-evidence-rules.md):
   - Map every AC-x to concrete proof (test/API output for BE; live video + auto DOM-boxed `[AC-x]` screenshots for FE via `node bin/pr-delivery.mjs verify`).
   - If ANY AC lacks evidence, BLOCK and list missing items (Branch 4).
4. Run security scan (`node bin/pr-delivery.mjs security --staged .`).
5. STOP at Checkpoint 2 with: Diff summary + Verify output + 3-Lens report + AC Evidence table + Commit message + Drafted reviewer replies.
```
