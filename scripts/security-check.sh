#!/usr/bin/env bash
set -euo pipefail

# Pre-push / pre-commit security & secret hygiene scanner (Layer 1 Security Gate)
# Usage:
#   ./scripts/security-check.sh [target_dir]
#   ./scripts/security-check.sh --staged [repo_dir]

MODE="dir"
TARGET_DIR="."

while [[ $# -gt 0 ]]; do
  case "$1" in
    --staged) MODE="staged"; shift ;;
    -h|--help)
      echo "Usage: $0 [--staged] [target_dir]"
      exit 0
      ;;
    *) TARGET_DIR="$1"; shift ;;
  esac
done

TMP_HITS="$(mktemp "${TMPDIR:-/tmp}/pr-delivery-sec.XXXXXX")"
trap 'rm -f "$TMP_HITS"' EXIT

FAILED=0

PATTERNS=(
  'ghp_[A-Za-z0-9]{20,}'
  'gho_[A-Za-z0-9]{20,}'
  'github_pat_[A-Za-z0-9_]{20,}'
  'AIza[0-9A-Za-z_-]{30,}'
  'sk-[A-Za-z0-9_-]{20,}'
  'xox[baprs]-[A-Za-z0-9-]{10,}'
  'AKIA[0-9A-Z]{16}'
  'eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}'
  'Authorization:[[:space:]]*Bearer[[:space:]]+[A-Za-z0-9._-]{16,}'
  'BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY'
  '(API_KEY|ACCESS_TOKEN|SECRET_KEY)[[:space:]]*[:=][[:space:]]*["'\'']?[A-Za-z0-9_/-]{16,}'
)

echo "=== Security Hygiene Scan ($MODE): $TARGET_DIR ==="

if [[ "$MODE" == "staged" ]]; then
  DIFF_CONTENT="$(git -C "$TARGET_DIR" diff --cached -U0 -- . ':(exclude)scripts/security-check.sh' ':(exclude)tests/*' || true)"
  for pat in "${PATTERNS[@]}"; do
    if printf '%s\n' "$DIFF_CONTENT" | grep -nE '^\+[^+]' | grep -E "$pat" >"$TMP_HITS" 2>/dev/null; then
      echo "[FAIL] Potential secret in staged diff matching pattern: $pat" >&2
      cat "$TMP_HITS" >&2
      FAILED=1
    fi
  done
  STAGED_FORBIDDEN="$(git -C "$TARGET_DIR" diff --cached --name-only | grep -E '(^|/)\.env($|\.)|\.(pem|key|p12|pfx)$' | grep -v '\.example$' || true)"
  if [[ -n "$STAGED_FORBIDDEN" ]]; then
    echo "[FAIL] Forbidden secret/key file(s) staged for commit:" >&2
    echo "$STAGED_FORBIDDEN" >&2
    FAILED=1
  fi
else
  for pat in "${PATTERNS[@]}"; do
    if grep -rnE \
      --exclude-dir=.git \
      --exclude-dir=node_modules \
      --exclude-dir=__pycache__ \
      --exclude-dir=tests \
      --exclude="security-check.sh" \
      "$pat" "$TARGET_DIR" >"$TMP_HITS" 2>/dev/null; then
      echo "[FAIL] Potential secret detected matching pattern: $pat" >&2
      cat "$TMP_HITS" >&2
      FAILED=1
    fi
  done

  if [[ -d "$TARGET_DIR/.git" ]]; then
    FORBIDDEN_FILES="$(git -C "$TARGET_DIR" ls-files | grep -E '(^|/)\.env($|\.)|\.(pem|key|p12|pfx)$' | grep -v '\.example$' || true)"
    if [[ -n "$FORBIDDEN_FILES" ]]; then
      echo "[FAIL] Tracked secret/key file(s) detected:" >&2
      echo "$FORBIDDEN_FILES" >&2
      FAILED=1
    fi
  fi
fi

if [[ "$FAILED" -ne 0 ]]; then
  echo "[BLOCKED] Security check failed. Remove sensitive values before committing/pushing." >&2
  exit 1
fi

echo "[PASS] Zero secret patterns or forbidden key/env files detected."
