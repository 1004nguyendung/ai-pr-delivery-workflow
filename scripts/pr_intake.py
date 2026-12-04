#!/usr/bin/env python3
"""Step 1 CLI intake & gate evaluator for AI PR Delivery Workflow.

Fetches PR metadata, CI checks (statusCheckRollup), and GraphQL reviewThreads
(distinguishing unresolved vs resolved threads) via `gh`, then evaluates hard
gates (AC presence, FE screenshot evidence, non-visual exemption, merge conflict,
and failing CI checks).

Usage:
  python3 scripts/pr_intake.py <owner/repo> <pr_number> [--json] [--strict]
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from typing import Any, Dict, List, Tuple

FE_FILE_RE = re.compile(r"\.(tsx|jsx|css|scss|sass|less|vue|svelte|html)$", re.I)
IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]+\)|<img\b", re.I)
AC_RE = re.compile(r"\bAC[-_ ]?\d+|Acceptance Criteria", re.I)
NON_VISUAL_RE = re.compile(r"Visual\s+Impact\s*:\s*None\b", re.I)

GRAPHQL_QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      title
      url
      state
      mergeable
      body
      files(first: 100) {
        nodes { path }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 50) {
                nodes {
                  ... on CheckRun { name conclusion status }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          comments(first: 10) {
            nodes {
              author { login }
              body
            }
          }
        }
      }
    }
  }
}
"""


def parse_repo(repo: str) -> Tuple[str, str]:
    parts = repo.strip().split("/")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise ValueError(f"Invalid repo '{repo}'. Expected '<owner>/<name>'.")
    return parts[0], parts[1]


def extract_ci_failures(pr_data: Dict[str, Any]) -> List[Dict[str, str]]:
    failures: List[Dict[str, str]] = []
    commits = (pr_data.get("commits") or {}).get("nodes") or []
    if not commits:
        return failures
    rollup = ((commits[-1].get("commit") or {}).get("statusCheckRollup") or {})
    contexts = (rollup.get("contexts") or {}).get("nodes") or []
    for ctx in contexts:
        if not isinstance(ctx, dict):
            continue
        if "conclusion" in ctx:
            concl = (ctx.get("conclusion") or "").upper()
            if concl in {"FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED"}:
                failures.append({"name": ctx.get("name") or "unknown", "state": concl})
        elif "state" in ctx:
            st = (ctx.get("state") or "").upper()
            if st in {"FAILURE", "ERROR"}:
                failures.append({"name": ctx.get("context") or "unknown", "state": st})
    return failures


def extract_review_threads(pr_data: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], int]:
    threads = (pr_data.get("reviewThreads") or {}).get("nodes") or []
    unresolved: List[Dict[str, Any]] = []
    resolved_count = 0
    for th in threads:
        if not isinstance(th, dict):
            continue
        if th.get("isResolved"):
            resolved_count += 1
            continue
        comments = (th.get("comments") or {}).get("nodes") or []
        first = comments[0] if comments else {}
        last = comments[-1] if comments else {}
        unresolved.append(
            {
                "path": th.get("path") or "<general>",
                "line": th.get("line"),
                "is_outdated": bool(th.get("isOutdated")),
                "comment_count": len(comments),
                "author": ((first.get("author") or {}).get("login") or "unknown"),
                "last_author": ((last.get("author") or {}).get("login") or "unknown"),
                "excerpt": ((first.get("body") or "").strip().replace("\n", " "))[:140],
            }
        )
    return unresolved, resolved_count


def evaluate_pr_gates(pr_data: Dict[str, Any]) -> Dict[str, Any]:
    """Pure gate evaluator — deterministic & testable without network access."""
    state = (pr_data.get("state") or "UNKNOWN").upper()
    mergeable = (pr_data.get("mergeable") or "UNKNOWN").upper()
    body = pr_data.get("body") or ""
    files = [
        n.get("path", "")
        for n in ((pr_data.get("files") or {}).get("nodes") or [])
        if isinstance(n, dict)
    ]

    is_fe = any(FE_FILE_RE.search(p) for p in files)
    non_visual_exempt = bool(NON_VISUAL_RE.search(body))
    has_image = bool(IMAGE_RE.search(body))
    has_ac = bool(AC_RE.search(body))

    # R3.1 PR State Guard: only OPEN PRs can trigger Conflict Branch 2
    conflict_triggered = state == "OPEN" and mergeable == "CONFLICTING"

    ci_failures = extract_ci_failures(pr_data)
    unresolved_threads, resolved_count = extract_review_threads(pr_data)

    warnings: List[Dict[str, str]] = []
    if conflict_triggered:
        warnings.append(
            {
                "branch": "Branch 2",
                "code": "MERGE_CONFLICT",
                "message": "PR is OPEN and has merge conflicts with base branch.",
            }
        )
    if not has_ac:
        warnings.append(
            {
                "branch": "Branch 1",
                "code": "MISSING_AC",
                "message": "No explicit AC-x / Acceptance Criteria section detected in PR body.",
            }
        )
    if is_fe and not non_visual_exempt and not has_image:
        warnings.append(
            {
                "branch": "Branch 4",
                "code": "MISSING_FE_SCREENSHOT",
                "message": "Frontend UI files changed without screenshot evidence (and no 'Visual Impact: None' exemption).",
            }
        )
    if ci_failures:
        names = ", ".join(f["name"] for f in ci_failures)
        warnings.append(
            {
                "branch": "Branch 3",
                "code": "CI_FAILED",
                "message": f"Failing CI check(s): {names}",
            }
        )
    if unresolved_threads:
        warnings.append(
            {
                "branch": "Checkpoint 1",
                "code": "UNRESOLVED_THREADS",
                "message": f"{len(unresolved_threads)} unresolved inline review thread(s) require FIX/REFUTE triage.",
            }
        )

    return {
        "number": pr_data.get("number"),
        "title": pr_data.get("title") or "",
        "url": pr_data.get("url") or "",
        "state": state,
        "mergeable": mergeable,
        "files_count": len(files),
        "is_frontend": is_fe,
        "non_visual_exempt": non_visual_exempt,
        "has_ac": has_ac,
        "has_image": has_image,
        "conflict_triggered": conflict_triggered,
        "ci_failures": ci_failures,
        "unresolved_threads": unresolved_threads,
        "resolved_threads_count": resolved_count,
        "warnings": warnings,
        "gate_passed": len(warnings) == 0,
    }


def fetch_pr_graphql(owner: str, name: str, pr_number: int) -> Dict[str, Any]:
    cmd = [
        "gh",
        "api",
        "graphql",
        "-f",
        f"query={GRAPHQL_QUERY}",
        "-F",
        f"owner={owner}",
        "-F",
        f"name={name}",
        "-F",
        f"number={pr_number}",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"gh api graphql failed: {proc.stderr.strip() or proc.stdout.strip()}")
    payload = json.loads(proc.stdout)
    if payload.get("errors"):
        raise RuntimeError(f"GraphQL errors: {payload['errors']}")
    pr = ((payload.get("data") or {}).get("repository") or {}).get("pullRequest")
    if not pr:
        raise RuntimeError(f"PR #{pr_number} not found in {owner}/{name}")
    return pr


def format_human_report(report: Dict[str, Any]) -> str:
    lines = [
        f"PR #{report['number']}: {report['title']}",
        f"  State: {report['state']} | Mergeable: {report['mergeable']} | Conflict Branch: {report['conflict_triggered']}",
        f"  Files: {report['files_count']} | Frontend: {report['is_frontend']} (Non-Visual Exempt: {report['non_visual_exempt']})",
        f"  AC Section: {report['has_ac']} | Screenshot: {report['has_image']} | CI Failures: {len(report['ci_failures'])}",
        f"  Review Threads: {len(report['unresolved_threads'])} unresolved / {report['resolved_threads_count']} resolved",
    ]
    for idx, th in enumerate(report["unresolved_threads"], 1):
        loc = f"{th['path']}:{th['line']}" if th["line"] else th["path"]
        outdated = " [outdated]" if th["is_outdated"] else ""
        lines.append(
            f"    Thread #{idx} ({th['author']} -> last:{th['last_author']}) @ {loc}{outdated}: {th['excerpt']}"
        )
    for w in report["warnings"]:
        lines.append(f"  [GATE {w['code']} - {w['branch']}] {w['message']}")
    if report["gate_passed"]:
        lines.append("  [PASS] All Step 1 intake & evidence gates satisfied.")
    return "\n".join(lines)


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PR Intake, Thread Triage & Hard Gate Evaluator")
    parser.add_argument("repo", help="GitHub repository in '<owner>/<name>' format")
    parser.add_argument("pr_number", type=int, help="Pull Request number")
    parser.add_argument("--json", action="store_true", help="Output structured JSON for AI agents")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Exit with code 1 if any gate warning is triggered",
    )
    args = parser.parse_args(argv)

    try:
        owner, name = parse_repo(args.repo)
        pr_data = fetch_pr_graphql(owner, name, args.pr_number)
        report = evaluate_pr_gates(pr_data)
    except Exception as exc:
        print(f"[ALERT] pr-intake-check failed: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_human_report(report))

    if args.strict and not report["gate_passed"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
