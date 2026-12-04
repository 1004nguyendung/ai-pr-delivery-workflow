# Rules Change Log (A2)

Tracks every revision to `rules/engineering-rules.md`, `rules/adversarial-review-rules.md`, and `rules/ac-evidence-rules.md`, including what triggered the change and which outdated patterns were retired or tightened.

---

## Maintenance Cadence & Retirement Criteria
- **Review trigger:** Whenever an AI run misses a review issue, produces noisy/false-positive output, triggers >2 bot review rounds, or misses AC evidence.
- **Retirement / rewrite criteria:** Any rule that causes repeated friction without catching real defects across 3 consecutive runs is tightened, narrowed to a specific step, or removed.

---

## Version History

### `v1.0.0` — 2026-12-04 (Initial Packaged Baseline)
- **Author:** Dũng Nguyễn (`1004nguyendung`)
- **Added `rules/engineering-rules.md` (R1–R5):**
  - Codified strict audit-before-edit (Checkpoint 1), Fix vs Refute classification to stop blind bot-review loops, scoped diffs & conflict isolation, complete PR finish loop (commit + push + reply), and zero-secret hygiene.
- **Added `rules/adversarial-review-rules.md` (Lenses 1–3):**
  - Codified the 3 adversarial engineering lenses (*100x faster*, *Delete half without breaking anything*, *Bug → property test, implicit invariants & counterexamples*) with explicit safety boundary (`Scoped PR Mode` vs `Deep Audit Mode`).
- **Added `rules/ac-evidence-rules.md` (E1–E4):**
  - Codified mandatory 1-to-1 AC Evidence table for every PR and mandatory annotated screenshots (`[AC-x]` callout boxes) for Frontend PRs as a hard block at Checkpoint 2.
