#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_SRC="$REPO_DIR/skills/pr-delivery"

if [[ ! -f "$SKILL_SRC/SKILL.md" ]]; then
  echo "[ERROR] Missing skill source at $SKILL_SRC/SKILL.md" >&2
  exit 1
fi

install_target() {
  local target_base="$1"
  local label="$2"
  mkdir -p "$target_base"
  local link_path="$target_base/pr-delivery"
  if [[ -L "$link_path" || -e "$link_path" ]]; then
    rm -rf "$link_path"
  fi
  ln -s "$SKILL_SRC" "$link_path"
  echo "[OK] Linked pr-delivery skill for $label -> $link_path"
}

install_target "$HOME/.gemini/config/skills" "Antigravity CLI"
install_target "$HOME/.claude/skills" "Claude Code"

chmod +x "$REPO_DIR/scripts/"*.sh "$REPO_DIR/scripts/"*.py 2>/dev/null || true

echo ""
echo "Installation complete!"
echo "Next step: Open any Git repo in Antigravity CLI or Claude Code and run:"
echo "  Use skill pr-delivery in audit-only mode for PR <GitHub PR URL>"
