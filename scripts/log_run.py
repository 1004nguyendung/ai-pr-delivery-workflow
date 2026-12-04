#!/usr/bin/env python3
"""Safe structured usage logger, summary calculator & failure alert emitter (A3 / Layer 1).

Usage:
  Log a run:
    python3 scripts/log_run.py --task "PR-1074" --type FE --mode audit-only \
      --duration-min 2 --baseline-min 20 --steps-auto 9 --status PASS --note "Audit done"

  Print aggregate metrics from a log file:
    python3 scripts/log_run.py --summary [--log-file ~/.pr-delivery-usage-log.md]
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
import urllib.request
from pathlib import Path
from typing import Dict, List

HEADER = (
    "# PR Delivery Workflow — Local Usage Log\n\n"
    "| Timestamp | Task / PR Ref | Type | Mode | Baseline (min) | Actual (min) | Auto Steps | Status | Notes |\n"
    "| :--- | :--- | :-: | :--- | :-: | :-: | :-: | :-: | :--- |\n"
)

VALID_TYPES = {"FE", "BE", "FULLSTACK", "DOCS", "INFRA"}
VALID_STATUSES = {"PASS", "FAIL"}
ROW_RE = re.compile(r"^\|(.+)\|$")


def sanitize_cell(value: str) -> str:
    """Escape Markdown table delimiters and collapse line breaks so rows never corrupt."""
    cleaned = value.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    cleaned = cleaned.replace("|", "\\|").strip()
    return cleaned


def validate_entry(
    task: str,
    pr_type: str,
    duration_min: float,
    baseline_min: float,
    steps_auto: int,
    status: str,
) -> None:
    if not task or not task.strip():
        raise ValueError("--task must be a non-empty string.")
    if pr_type.upper() not in VALID_TYPES:
        raise ValueError(f"--type must be one of {sorted(VALID_TYPES)}, got '{pr_type}'.")
    if duration_min < 0 or baseline_min < 0:
        raise ValueError("--duration-min and --baseline-min must be >= 0.")
    if not (0 <= steps_auto <= 10):
        raise ValueError(f"--steps-auto must be between 0 and 10, got {steps_auto}.")
    if status.upper() not in VALID_STATUSES:
        raise ValueError(f"--status must be PASS or FAIL, got '{status}'.")


def format_row(
    timestamp: str,
    task: str,
    pr_type: str,
    mode: str,
    baseline_min: float,
    duration_min: float,
    steps_auto: int,
    status: str,
    note: str,
) -> str:
    def _num(v: float) -> str:
        return str(int(v)) if float(v).is_integer() else f"{v:.1f}"

    cells = [
        sanitize_cell(timestamp),
        sanitize_cell(task),
        pr_type.upper(),
        sanitize_cell(mode),
        _num(baseline_min),
        _num(duration_min),
        f"{steps_auto}/10",
        status.upper(),
        sanitize_cell(note),
    ]
    return "| " + " | ".join(cells) + " |\n"


def split_markdown_row(line: str) -> List[str]:
    """Split a markdown table row while respecting escaped pipes '\\|'."""
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    parts = re.split(r"(?<!\\)\|", stripped)
    return [p.replace("\\|", "|").strip() for p in parts]


def summarize_log(log_path: Path) -> Dict[str, float | int]:
    if not log_path.exists():
        raise FileNotFoundError(f"Usage log not found: {log_path}")

    runs = 0
    passes = 0
    total_baseline = 0.0
    total_actual = 0.0
    total_auto_steps = 0

    for line in log_path.read_text(encoding="utf-8").splitlines():
        if not ROW_RE.match(line.strip()):
            continue
        cols = split_markdown_row(line)
        if len(cols) != 9:
            continue
        # Skip header & separator rows
        if cols[0] == "Timestamp" or cols[0].startswith(":---") or cols[0].startswith("---"):
            continue
        runs += 1
        if cols[7].upper() == "PASS":
            passes += 1
        total_baseline += float(cols[4])
        total_actual += float(cols[5])
        auto_part = cols[6].split("/")[0].strip()
        total_auto_steps += int(auto_part)

    time_saved = total_baseline - total_actual
    saved_pct = (time_saved / total_baseline * 100.0) if total_baseline > 0 else 0.0
    return {
        "total_runs": runs,
        "pass_runs": passes,
        "fail_runs": runs - passes,
        "pass_rate_pct": round((passes / runs * 100.0), 1) if runs else 0.0,
        "avg_baseline_min": round(total_baseline / runs, 1) if runs else 0.0,
        "avg_actual_min": round(total_actual / runs, 1) if runs else 0.0,
        "total_time_saved_min": round(time_saved, 1),
        "time_saved_pct": round(saved_pct, 1),
        "avg_automation_pct": round((total_auto_steps / (runs * 10) * 100.0), 1) if runs else 0.0,
    }


def emit_failure_alert(task: str, mode: str, note: str) -> None:
    print(f"[ALERT] Workflow run FAILED for {task} ({mode}): {note}", file=sys.stderr)
    webhook = os.environ.get("WORKFLOW_ERROR_WEBHOOK_URL", "").strip()
    if webhook:
        payload = json.dumps(
            {"text": f"[PR-Delivery Workflow ALERT] Task `{task}` FAILED ({mode}): {note}"}
        ).encode("utf-8")
        req = urllib.request.Request(
            webhook, data=payload, headers={"Content-Type": "application/json"}, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=5):
                pass
        except Exception as exc:
            print(f"[WARN] Failed to deliver webhook alert: {exc}", file=sys.stderr)


def main(argv: List[str] | None = None) -> int:
    default_log = os.environ.get("WORKFLOW_LOG_FILE", str(Path.home() / ".pr-delivery-usage-log.md"))
    parser = argparse.ArgumentParser(description="Safe usage logger & summary tool for pr-delivery")
    parser.add_argument("--summary", action="store_true", help="Print aggregate metrics from log")
    parser.add_argument("--json", action="store_true", help="Output summary as JSON")
    parser.add_argument("--task", default="", help="Task or PR reference")
    parser.add_argument("--type", dest="pr_type", default="FE", help="FE|BE|FULLSTACK|DOCS|INFRA")
    parser.add_argument("--mode", default="full", help="Execution mode (full|audit-only|deep-audit)")
    parser.add_argument("--duration-min", type=float, default=0.0, help="Actual duration in minutes")
    parser.add_argument("--baseline-min", type=float, default=0.0, help="Manual baseline in minutes")
    parser.add_argument("--steps-auto", type=int, default=9, help="Automated steps out of 10")
    parser.add_argument("--status", default="PASS", help="PASS or FAIL")
    parser.add_argument("--note", default="", help="Short run summary or error details")
    parser.add_argument("--log-file", default=default_log, help="Target Markdown log file path")
    args = parser.parse_args(argv)

    log_path = Path(args.log_file)

    if args.summary:
        try:
            stats = summarize_log(log_path)
        except Exception as exc:
            print(f"[ERROR] {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(stats, indent=2))
        else:
            print(f"=== PR Delivery Usage Summary ({log_path}) ===")
            print(f"  Runs: {stats['total_runs']} (PASS: {stats['pass_runs']}, FAIL: {stats['fail_runs']}, Rate: {stats['pass_rate_pct']}%)")
            print(f"  Avg Time: {stats['avg_baseline_min']} min -> {stats['avg_actual_min']} min (Saved: {stats['total_time_saved_min']} min / {stats['time_saved_pct']}%)")
            print(f"  Avg Automation: {stats['avg_automation_pct']}%")
        return 0

    try:
        validate_entry(
            args.task,
            args.pr_type,
            args.duration_min,
            args.baseline_min,
            args.steps_auto,
            args.status,
        )
    except ValueError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 2

    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if not log_path.exists():
        log_path.write_text(HEADER, encoding="utf-8")

    row = format_row(
        ts,
        args.task,
        args.pr_type,
        args.mode,
        args.baseline_min,
        args.duration_min,
        args.steps_auto,
        args.status,
        args.note,
    )
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(row)

    print(f"[LOGGED] {ts} | {args.task} ({args.pr_type.upper()}/{args.mode}) | STATUS={args.status.upper()} -> {log_path}")

    if args.status.upper() != "PASS":
        emit_failure_alert(args.task, args.mode, args.note)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
