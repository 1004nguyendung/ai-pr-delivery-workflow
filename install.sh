#!/usr/bin/env bash
set -euo pipefail

# Safe installer for AI PR Delivery Workflow CLI skill
# Usage:
#   ./install.sh            # Install symlinks safely (backs up non-symlink existing folders)
#   ./install.sh --check    # Verify installation and runtime dependencies
#   ./install.sh --uninstall # Remove only symlinks pointing to this repo

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_SRC="$REPO_DIR/skills/pr-delivery"
HOME_ROOT="${PR_DELIVERY_HOME:-$HOME}"

TARGETS=(
  "$HOME_ROOT/.gemini/config/skills|Antigravity CLI"
  "$HOME_ROOT/.claude/skills|Claude Code"
)

ACTION="install"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) ACTION="check"; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -h|--help)
      echo "Usage: $0 [--check | --uninstall]"
      exit 0
      ;;
    *) echo "[ERROR] Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$SKILL_SRC/SKILL.md" ]]; then
  echo "[ERROR] Missing skill source at $SKILL_SRC/SKILL.md" >&2
  exit 1
fi

do_install() {
  local ts
  ts="$(date '+%Y%m%d%H%M%S')"
  for entry in "${TARGETS[@]}"; do
    local base="${entry%%|*}"
    local label="${entry#*|}"
    local link_path="$base/pr-delivery"
    mkdir -p "$base"

    if [[ -L "$link_path" ]]; then
      rm -f "$link_path"
    elif [[ -e "$link_path" ]]; then
      local backup="${link_path}.bak.${ts}"
      mv "$link_path" "$backup"
      echo "[BACKUP] Preserved existing non-symlink at $link_path -> $backup"
    fi

    ln -s "$SKILL_SRC" "$link_path"
    echo "[OK] Linked pr-delivery skill for $label -> $link_path"
  done

  chmod +x "$REPO_DIR/scripts/"*.sh "$REPO_DIR/scripts/"*.py 2>/dev/null || true
  echo ""
  echo "Installation complete! Run './install.sh --check' to verify environment."
}

do_check() {
  local failed=0
  echo "=== Checking Installed Skill Links ==="
  for entry in "${TARGETS[@]}"; do
    local base="${entry%%|*}"
    local label="${entry#*|}"
    local link_path="$base/pr-delivery"
    if [[ -L "$link_path" && "$(readlink "$link_path")" == "$SKILL_SRC" ]]; then
      echo "[OK] $label: $link_path -> $SKILL_SRC"
    else
      echo "[FAIL] $label: expected symlink $link_path -> $SKILL_SRC" >&2
      failed=1
    fi
  done

  echo "=== Checking Runtime Dependencies ==="
  for bin in git gh python3; do
    if command -v "$bin" >/dev/null 2>&1; then
      echo "[OK] $bin found: $(command -v "$bin")"
    else
      echo "[FAIL] Missing required binary: $bin" >&2
      failed=1
    fi
  done
  if python3 -c "import PIL" >/dev/null 2>&1; then
    echo "[OK] Pillow (PIL) available for scripts/annotate-evidence.py"
  else
    echo "[WARN] Pillow (PIL) not installed — FE screenshot annotation requires 'pip install pillow'"
  fi

  return "$failed"
}

do_uninstall() {
  for entry in "${TARGETS[@]}"; do
    local base="${entry%%|*}"
    local label="${entry#*|}"
    local link_path="$base/pr-delivery"
    if [[ -L "$link_path" && "$(readlink "$link_path")" == "$SKILL_SRC" ]]; then
      rm -f "$link_path"
      echo "[OK] Removed symlink for $label: $link_path"
    elif [[ -e "$link_path" ]]; then
      echo "[SKIP] $link_path does not point to this repo; leaving untouched."
    else
      echo "[SKIP] $label not installed."
    fi
  done
}

case "$ACTION" in
  install) do_install ;;
  check) do_check ;;
  uninstall) do_uninstall ;;
esac
