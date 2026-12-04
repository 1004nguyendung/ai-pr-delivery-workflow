#!/usr/bin/env bash
set -euo pipefail

# Step 1 CLI helper: Fetch PR metadata, inline review comment count, conflict status,
# and quick AC/screenshot evidence presence check via GitHub CLI (`gh`).
# Usage: ./scripts/pr-intake-check.sh <owner/repo> <pr_number>

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <owner/repo> <pr_number>" >&2
  exit 2
fi

REPO="$1"
PR_NUM="$2"

if ! command -v gh >/dev/null 2>&1; then
  echo "[ALERT] GitHub CLI (gh) is not installed." >&2
  exit 1
fi

META="$(gh pr view "$PR_NUM" --repo "$REPO" --json number,title,state,mergeable,files,body,reviews,comments)" || {
  echo "[ALERT] Failed to fetch PR #$PR_NUM from $REPO via gh." >&2
  exit 1
}

INLINE_COUNT="$(gh api "repos/$REPO/pulls/$PR_NUM/comments" --jq 'length')" || {
  echo "[ALERT] Failed to fetch inline review comments for $REPO#$PR_NUM." >&2
  exit 1
}

python3 - "$META" "$INLINE_COUNT" <<'PY'
import json, re, sys

meta = json.loads(sys.argv[1])
inline_count = int(sys.argv[2])
body = meta.get("body") or ""
state = meta.get("state", "UNKNOWN")
mergeable = meta.get("mergeable", "UNKNOWN")
files = [f.get("path", "") for f in meta.get("files", [])]

is_fe = any(re.search(r'\.(tsx|jsx|css|scss|vue|svelte)$', p) for p in files)
has_image = bool(re.search(r'!\[[^\]]*\]\([^)]+\)|<img\b', body, re.I))
has_ac = bool(re.search(r'\bAC[-_ ]?\d+|Acceptance Criteria', body, re.I))

conflict_flag = (state == "OPEN" and mergeable == "CONFLICTING")
evidence_warn = (is_fe and not has_image)

print(f"PR #{meta['number']}: {meta['title']}")
print(f"  State: {state} | Mergeable: {mergeable} | Conflict Branch Triggered: {conflict_flag}")
print(f"  Files changed: {len(files)} | Frontend files detected: {is_fe}")
print(f"  Top-level reviews: {len(meta.get('reviews', []))} | Top-level comments: {len(meta.get('comments', []))} | Inline comments: {inline_count}")
print(f"  AC section present: {has_ac} | Image/Screenshot in PR body: {has_image}")
if evidence_warn:
    print("  [GATE WARNING - Branch 4] Frontend files changed but NO screenshot detected in PR body!")
if not has_ac:
    print("  [GATE WARNING - Branch 1] No explicit AC-x / Acceptance Criteria section detected in PR body!")
PY
