#!/usr/bin/env bash
set -euo pipefail

# Structured usage & error-notification logger for AI PR Delivery Workflow
# Usage:
#   ./scripts/log-run.sh --task "PR-1074" --type "FE" --mode "audit-only" \
#     --duration-min 6 --baseline-min 35 --steps-auto 9 --status "PASS" --note "Audit verified"

TASK=""
PR_TYPE="FE"
MODE="full"
DURATION_MIN="0"
BASELINE_MIN="0"
STEPS_AUTO="9"
STATUS="PASS"
NOTE=""
LOG_FILE="${WORKFLOW_LOG_FILE:-$HOME/.pr-delivery-usage-log.md}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --task) TASK="$2"; shift 2 ;;
    --type) PR_TYPE="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --duration-min) DURATION_MIN="$2"; shift 2 ;;
    --baseline-min) BASELINE_MIN="$2"; shift 2 ;;
    --steps-auto) STEPS_AUTO="$2"; shift 2 ;;
    --status) STATUS="$2"; shift 2 ;;
    --note) NOTE="$2"; shift 2 ;;
    --log-file) LOG_FILE="$2"; shift 2 ;;
    *) echo "[ERROR] Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$TASK" ]]; then
  echo "[ERROR] --task is required (e.g., --task 'PR-1074')" >&2
  exit 2
fi

TIMESTAMP="$(date '+%Y-%m-%d %H:%M')"

if [[ ! -f "$LOG_FILE" ]]; then
  mkdir -p "$(dirname "$LOG_FILE")"
  cat <<'HEADER' > "$LOG_FILE"
# PR Delivery Workflow — Local Usage Log

| Timestamp | Task / PR Ref | Type | Mode | Baseline (min) | Actual (min) | Auto Steps | Status | Notes |
| :--- | :--- | :-: | :--- | :-: | :-: | :-: | :-: | :--- |
HEADER
fi

printf "| %s | %s | %s | %s | %s | %s | %s/10 | %s | %s |\n" \
  "$TIMESTAMP" "$TASK" "$PR_TYPE" "$MODE" "$BASELINE_MIN" "$DURATION_MIN" "$STEPS_AUTO" "$STATUS" "$NOTE" >> "$LOG_FILE"

echo "[LOGGED] $TIMESTAMP | $TASK ($PR_TYPE/$MODE) | STATUS=$STATUS -> $LOG_FILE"

if [[ "$STATUS" != "PASS" ]]; then
  echo "[ALERT] Workflow run FAILED for $TASK: $NOTE" >&2
  if [[ -n "${WORKFLOW_ERROR_WEBHOOK_URL:-}" ]]; then
    PAYLOAD="$(python3 -c 'import json,sys; print(json.dumps({"text": f"[PR-Delivery Workflow ALERT] Task `{sys.argv[1]}` FAILED ({sys.argv[2]}): {sys.argv[3]}"}))' "$TASK" "$MODE" "$NOTE")"
    curl -sS -X POST -H 'Content-type: application/json' --data "$PAYLOAD" "$WORKFLOW_ERROR_WEBHOOK_URL" >/dev/null || \
      echo "[WARN] Failed to deliver webhook alert" >&2
  fi
fi
