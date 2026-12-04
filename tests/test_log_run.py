"""Unit & property-based table-integrity tests for scripts/log_run.py."""

import io
import random
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import log_run  # noqa: E402


class TestLogRunUnit(unittest.TestCase):
    def test_validation_rejects_bad_inputs(self):
        with self.assertRaises(ValueError):
            log_run.validate_entry("", "FE", 5, 20, 9, "PASS")
        with self.assertRaises(ValueError):
            log_run.validate_entry("PR-1", "INVALID", 5, 20, 9, "PASS")
        with self.assertRaises(ValueError):
            log_run.validate_entry("PR-1", "FE", -1, 20, 9, "PASS")
        with self.assertRaises(ValueError):
            log_run.validate_entry("PR-1", "FE", 5, 20, 11, "PASS")
        with self.assertRaises(ValueError):
            log_run.validate_entry("PR-1", "FE", 5, 20, 9, "MAYBE")

    def test_summary_calculations_and_fail_alert(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_path = Path(tmp) / "usage.md"
            rc1 = log_run.main(
                [
                    "--task", "PR-10",
                    "--type", "FE",
                    "--mode", "full",
                    "--baseline-min", "40",
                    "--duration-min", "10",
                    "--steps-auto", "9",
                    "--status", "PASS",
                    "--note", "Clean | with pipe\nand newline",
                    "--log-file", str(log_path),
                ]
            )
            self.assertEqual(rc1, 0)

            stderr_buf = io.StringIO()
            with redirect_stderr(stderr_buf):
                rc2 = log_run.main(
                    [
                        "--task", "PR-11",
                        "--type", "BE",
                        "--mode", "audit-only",
                        "--baseline-min", "20",
                        "--duration-min", "10",
                        "--steps-auto", "8",
                        "--status", "FAIL",
                        "--note", "Lint failed",
                        "--log-file", str(log_path),
                    ]
                )
            self.assertEqual(rc2, 0)
            self.assertIn("[ALERT]", stderr_buf.getvalue())

            stats = log_run.summarize_log(log_path)
            self.assertEqual(stats["total_runs"], 2)
            self.assertEqual(stats["pass_runs"], 1)
            self.assertEqual(stats["fail_runs"], 1)
            self.assertEqual(stats["pass_rate_pct"], 50.0)
            self.assertEqual(stats["total_time_saved_min"], 40.0)
            self.assertEqual(stats["avg_automation_pct"], 85.0)


class TestLogRunPropertyInvariants(unittest.TestCase):
    def test_invariant_hostile_strings_never_corrupt_markdown_table(self):
        """Property test (200 trials): arbitrary pipes/newlines/unicode always yield exact 9-col rows."""
        rng = random.Random(1337)
        alphabet = list("abcXYZ0123456789 |`\"'\n\r\t[]()-_/#đưỡ")

        with tempfile.TemporaryDirectory() as tmp:
            log_path = Path(tmp) / "stress.md"
            log_path.write_text(log_run.HEADER, encoding="utf-8")

            expected_pass = 0
            for i in range(200):
                note = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 60)))
                task = f"PR-{i}|" + "".join(rng.choice(alphabet[:20]) for _ in range(5))
                status = rng.choice(["PASS", "FAIL"])
                if status == "PASS":
                    expected_pass += 1
                row = log_run.format_row(
                    "2026-12-04 20:00",
                    task,
                    rng.choice(["FE", "BE"]),
                    "audit-only",
                    20,
                    5,
                    9,
                    status,
                    note,
                )
                self.assertEqual(row.count("\n"), 1, "Row must remain single-line")
                cols = log_run.split_markdown_row(row)
                self.assertEqual(len(cols), 9, f"Row corrupted into {len(cols)} columns: {row}")
                with log_path.open("a", encoding="utf-8") as fh:
                    fh.write(row)

            stats = log_run.summarize_log(log_path)
            self.assertEqual(stats["total_runs"], 200)
            self.assertEqual(stats["pass_runs"], expected_pass)


if __name__ == "__main__":
    unittest.main()
