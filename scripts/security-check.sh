#!/usr/bin/env bash
set -euo pipefail

# Pre-push security & secret hygiene scanner (Layer 1 Security Gate)
# Usage: ./scripts/security-check.sh [target_dir]

TARGET_DIR="${1:-.}"
FAILED=0

echo "=== Security Hygiene Scan: $TARGET_DIR ==="

# 1. Check common secret/token/key patterns
PATTERNS=(
  'ghp_[A-Za-z0-9]{20,}'
  'gho_[A-Za-z0-9]{20,}'
  'AIza[0-9A-Za-z_-]{30,}'
  'sk-[A-Za-z0-9]{20,}'
  'xox[baprs]-[A-Za-z0-9-]{10,}'
  'AKIA[0-9A-Z]{16}'
  'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY'
  'API_KEY[[:space:]]*[:=][[:space:]]*["'\'']?[A-Za-z0-9_-]{16,}'
)

for pat in "${PATTERNS[@]}"; do
  if grep -rnE --exclude-dir=.git --exclude-dir=node_modules --exclude="security-check.sh" "$pat" "$TARGET_DIR" >/tmp/sec_hits.txt 2>/dev/null; then
    echo "[FAIL] Potential secret detected matching pattern: $pat" >&2
    cat /tmp/sec_hits.txt >&2
    FAILED=1
  fi
done

# 2. Check accidentally tracked .env files
if [[ -d "$TARGET_DIR/.git" ]]; then
  ENV_FILES="$(git -C "$TARGET_DIR" ls-files | grep -E '(^|/)\.env($|\.)' | grep -v '\.example$' || true)"
  if [[ -n "$ENV_FILES" ]]; then
    echo "[FAIL] Tracked .env file(s) detected:" >&2
    echo "$ENV_FILES" >&2
    FAILED=1
  fi
fi

rm -f /tmp/sec_hits.txt

if [[ "$FAILED" -ne 0 ]]; then
  echo "[BLOCKED] Security check failed. Remove sensitive values before pushing." >&2
  exit 1
fi

echo "[PASS] Zero secret patterns or tracked .env files detected."
