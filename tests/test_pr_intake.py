"""Unit & property-based invariant tests for scripts/pr_intake.py."""

import random
import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import pr_intake  # noqa: E402


def _make_pr(
    state="OPEN",
    mergeable="MERGEABLE",
    body="## Acceptance Criteria\n- AC-1: Works\n![AC-1](https://example.com/a.png)",
    files=None,
    threads=None,
    checks=None,
):
    files = files if files is not None else ["src/App.tsx"]
    threads = threads if threads is not None else []
    checks = checks if checks is not None else []
    return {
        "number": 42,
        "title": "feat: sample PR",
        "url": "https://github.com/org/repo/pull/42",
        "state": state,
        "mergeable": mergeable,
        "body": body,
        "files": {"nodes": [{"path": p} for p in files]},
        "commits": {
            "nodes": [
                {
                    "commit": {
                        "statusCheckRollup": {
                            "contexts": {"nodes": checks},
                        }
                    }
                }
            ]
        },
        "reviewThreads": {"nodes": threads},
    }


class TestPRIntakeUnit(unittest.TestCase):
    def test_parse_repo_valid_and_invalid(self):
        self.assertEqual(pr_intake.parse_repo("owner/repo"), ("owner", "repo"))
        for bad in ["", "only-owner", "a/b/c", "/repo", "owner/"]:
            with self.assertRaises(ValueError):
                pr_intake.parse_repo(bad)

    def test_clean_open_fe_pr_passes_all_gates(self):
        report = pr_intake.evaluate_pr_gates(_make_pr())
        self.assertTrue(report["gate_passed"])
        self.assertEqual(report["warnings"], [])

    def test_non_visual_fe_exemption_passes_without_screenshot(self):
        body = "## Acceptance Criteria\n- AC-1: Extract hook\nVisual Impact: None\n"
        report = pr_intake.evaluate_pr_gates(_make_pr(body=body, files=["src/useThing.tsx"]))
        self.assertTrue(report["non_visual_exempt"])
        self.assertTrue(report["gate_passed"])

    def test_fe_pr_without_screenshot_triggers_branch_4(self):
        body = "## Acceptance Criteria\n- AC-1: Redesign button\n"
        report = pr_intake.evaluate_pr_gates(_make_pr(body=body, files=["src/Button.tsx"]))
        codes = {w["code"] for w in report["warnings"]}
        self.assertIn("MISSING_FE_SCREENSHOT", codes)
        self.assertFalse(report["gate_passed"])

    def test_unresolved_vs_resolved_threads_and_ci_failures(self):
        threads = [
            {
                "isResolved": True,
                "isOutdated": True,
                "path": "a.kt",
                "line": None,
                "comments": {"nodes": [{"author": {"login": "bot"}, "body": "old"}]},
            },
            {
                "isResolved": False,
                "isOutdated": False,
                "path": "b.kt",
                "line": 88,
                "comments": {"nodes": [{"author": {"login": "bot"}, "body": "fix race condition"}]},
            },
        ]
        checks = [
            {"name": "unit-tests", "conclusion": "FAILURE", "status": "COMPLETED"},
            {"name": "lint", "conclusion": "SUCCESS", "status": "COMPLETED"},
            {"context": "ci/deploy", "state": "ERROR"},
        ]
        report = pr_intake.evaluate_pr_gates(
            _make_pr(files=["b.kt"], threads=threads, checks=checks)
        )
        self.assertEqual(report["resolved_threads_count"], 1)
        self.assertEqual(len(report["unresolved_threads"]), 1)
        self.assertEqual(len(report["ci_failures"]), 2)
        codes = {w["code"] for w in report["warnings"]}
        self.assertIn("UNRESOLVED_THREADS", codes)
        self.assertIn("CI_FAILED", codes)


class TestPRIntakePropertyInvariants(unittest.TestCase):
    def test_invariant_non_open_pr_never_triggers_conflict_branch(self):
        """Property test (R3.1): MERGED/CLOSED PRs must NEVER trigger MERGE_CONFLICT."""
        rng = random.Random(20261204)
        for _ in range(200):
            state = rng.choice(["MERGED", "CLOSED", "UNKNOWN"])
            mergeable = rng.choice(["CONFLICTING", "UNKNOWN", "MERGEABLE"])
            report = pr_intake.evaluate_pr_gates(_make_pr(state=state, mergeable=mergeable))
            self.assertFalse(report["conflict_triggered"])
            self.assertNotIn("MERGE_CONFLICT", {w["code"] for w in report["warnings"]})

    def test_invariant_thread_count_conservation(self):
        """Property test: len(unresolved) + resolved_count == total threads for all inputs."""
        rng = random.Random(42)
        for _ in range(200):
            n = rng.randint(0, 25)
            threads = [
                {
                    "isResolved": rng.choice([True, False]),
                    "isOutdated": rng.choice([True, False]),
                    "path": f"file_{i}.ts",
                    "line": rng.choice([None, i + 1]),
                    "comments": {"nodes": [{"author": {"login": "u"}, "body": "msg"}]},
                }
                for i in range(n)
            ]
            unresolved, resolved = pr_intake.extract_review_threads({"reviewThreads": {"nodes": threads}})
            self.assertEqual(len(unresolved) + resolved, n)

    def test_invariant_fe_without_image_or_exemption_always_blocks(self):
        """Property test (E2/E4): UI file diff without screenshot or exemption must always fail gate."""
        rng = random.Random(99)
        fe_exts = [".tsx", ".jsx", ".css", ".scss", ".vue", ".svelte"]
        for _ in range(200):
            ext = rng.choice(fe_exts)
            files = [f"backend/svc_{rng.randint(1,5)}.py", f"web/Page{rng.randint(1,9)}{ext}"]
            body = f"## Acceptance Criteria\n- AC-1: item {rng.randint(1, 100)}\n"
            report = pr_intake.evaluate_pr_gates(_make_pr(body=body, files=files))
            self.assertFalse(report["gate_passed"])
            self.assertIn("MISSING_FE_SCREENSHOT", {w["code"] for w in report["warnings"]})


if __name__ == "__main__":
    unittest.main()
