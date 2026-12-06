#!/usr/bin/env bash
set -euo pipefail

# Safe installer for AI PR Delivery Workflow CLI skill
# Usage: ./install.sh [--check | --uninstall]

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_SRC="$REPO_DIR/skills/pr-delivery"
RULE_SRC="$REPO_DIR/rules/global-triggers.md"
BIN_SRC="$REPO_DIR/bin/pr-delivery.mjs"
HOME_ROOT="${PR_DELIVERY_HOME:-$HOME}"
CLI_LINK="$HOME_ROOT/.local/bin/pr-delivery"

TARGETS=(
  "$HOME_ROOT/.gemini/config/skills|Antigravity CLI"
  "$HOME_ROOT/.claude/skills|Claude Code"
)

RULE_TARGETS=(
  "$HOME_ROOT/.gemini/config/rules/pr-delivery-triggers.md|Antigravity Global Rule"
  "$HOME_ROOT/.claude/rules/pr-delivery-triggers.md|Claude Code Global Rule"
)

ACTION="install"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) ACTION="check"; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -h|--help) echo "Usage: $0 [--check | --uninstall]"; exit 0 ;;
    *) echo "[ERROR] Unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -f "$SKILL_SRC/SKILL.md" ]] || { echo "[ERROR] Missing $SKILL_SRC/SKILL.md" >&2; exit 1; }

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
  if [[ -f "$RULE_SRC" ]]; then
    for entry in "${RULE_TARGETS[@]}"; do
      local link_path="${entry%%|*}"
      local label="${entry#*|}"
      mkdir -p "$(dirname "$link_path")"
      if [[ -L "$link_path" ]]; then
        rm -f "$link_path"
      elif [[ -e "$link_path" ]]; then
        local backup="${link_path}.bak.${ts}"
        mv "$link_path" "$backup"
        echo "[BACKUP] Preserved existing non-symlink at $link_path -> $backup"
      fi
      ln -s "$RULE_SRC" "$link_path"
      echo "[OK] Linked shorthand trigger rule for $label -> $link_path"
    done
  fi
  chmod +x "$REPO_DIR/bin/pr-delivery.mjs" "$REPO_DIR/examples/demo-sandbox.mjs" 2>/dev/null || true
  if [[ -f "$BIN_SRC" ]]; then
    mkdir -p "$(dirname "$CLI_LINK")"
    if [[ -L "$CLI_LINK" ]]; then
      rm -f "$CLI_LINK"
    elif [[ -e "$CLI_LINK" ]]; then
      local backup="${CLI_LINK}.bak.${ts}"
      mv "$CLI_LINK" "$backup"
      echo "[BACKUP] Preserved existing non-symlink at $CLI_LINK -> $backup"
    fi
    ln -s "$BIN_SRC" "$CLI_LINK"
    echo "[OK] Linked global CLI binary -> $CLI_LINK"
    case ":$PATH:" in
      *":$(dirname "$CLI_LINK"):"*) ;;
      *) echo "[INFO] Add '$(dirname "$CLI_LINK")' to your PATH to run 'pr-delivery' from any directory." ;;
    esac
  fi
  echo ""
  echo "Done! Next: yarn install && yarn console"
}

do_check() {
  local failed=0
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
  if [[ -f "$RULE_SRC" ]]; then
    for entry in "${RULE_TARGETS[@]}"; do
      local link_path="${entry%%|*}"
      local label="${entry#*|}"
      if [[ -L "$link_path" && "$(readlink "$link_path")" == "$RULE_SRC" ]]; then
        echo "[OK] $label: $link_path -> $RULE_SRC"
      else
        echo "[FAIL] $label: expected symlink $link_path -> $RULE_SRC" >&2
        failed=1
      fi
    done
  fi
  if [[ -f "$BIN_SRC" ]]; then
    if [[ -L "$CLI_LINK" && "$(readlink "$CLI_LINK")" == "$BIN_SRC" ]]; then
      echo "[OK] Global CLI: $CLI_LINK -> $BIN_SRC"
    else
      echo "[FAIL] Global CLI: expected symlink $CLI_LINK -> $BIN_SRC" >&2
      failed=1
    fi
  fi
  for bin in git gh node yarn; do
    if command -v "$bin" >/dev/null 2>&1; then
      echo "[OK] $bin: $(command -v "$bin")"
    else
      echo "[FAIL] Missing binary: $bin" >&2
      failed=1
    fi
  done
  if [[ -f "$REPO_DIR/dist/src/cli.js" ]]; then
    echo "[OK] Compiled CLI: $REPO_DIR/dist/src/cli.js"
  else
    echo "[FAIL] Compiled CLI missing ($REPO_DIR/dist/src/cli.js). Run 'yarn install && yarn build'." >&2
    failed=1
  fi
  if command -v ffmpeg >/dev/null 2>&1; then
    echo "[OK] ffmpeg: $(command -v ffmpeg)"
  else
    echo "[WARN] System ffmpeg not found; Playwright bundled ffmpeg will be used (run 'yarn setup:video')."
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
    fi
  done
  for entry in "${RULE_TARGETS[@]}"; do
    local link_path="${entry%%|*}"
    local label="${entry#*|}"
    if [[ -L "$link_path" && "$(readlink "$link_path")" == "$RULE_SRC" ]]; then
      rm -f "$link_path"
      echo "[OK] Removed trigger rule symlink for $label: $link_path"
    elif [[ -e "$link_path" ]]; then
      echo "[SKIP] $link_path does not point to this repo; leaving untouched."
    fi
  done
  if [[ -L "$CLI_LINK" && "$(readlink "$CLI_LINK")" == "$BIN_SRC" ]]; then
    rm -f "$CLI_LINK"
    echo "[OK] Removed global CLI symlink: $CLI_LINK"
  elif [[ -e "$CLI_LINK" ]]; then
    echo "[SKIP] $CLI_LINK does not point to this repo; leaving untouched."
  fi
}

case "$ACTION" in
  install) do_install ;;
  check) do_check ;;
  uninstall) do_uninstall ;;
esac
