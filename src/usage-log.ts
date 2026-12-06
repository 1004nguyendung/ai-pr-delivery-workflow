/**
 * Safe Structured Usage Logger, Summary Aggregator & Failure Alert Emitter (A3 / Layer 1).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const USAGE_HEADER =
  "# PR Delivery Workflow — Local Usage Log\n\n" +
  "| Timestamp | Task / PR Ref | Type | Mode | Baseline (min) | Actual (min) | Auto Steps | Status | Notes |\n" +
  "| :--- | :--- | :-: | :--- | :-: | :-: | :-: | :-: | :--- |\n";

const VALID_TYPES = new Set(["FE", "BE", "FULLSTACK", "DOCS", "INFRA"]);
const VALID_STATUSES = new Set(["PASS", "FAIL"]);

export interface UsageLogInput {
  timestamp?: string;
  task: string;
  type: string;
  mode?: string;
  baselineMin: number;
  durationMin: number;
  stepsAuto: number;
  status: string;
  note?: string;
}

export interface UsageLogRow {
  timestamp: string;
  task: string;
  type: string;
  mode: string;
  baselineMin: number;
  actualMin: number;
  autoSteps: string;
  status: string;
  notes: string;
}

export interface UsageLogSummary {
  totalRuns: number;
  passRuns: number;
  failRuns: number;
  passRatePct: number;
  avgBaselineMin: number;
  avgActualMin: number;
  totalTimeSavedMin: number;
  timeSavedPct: number;
  avgAutomationPct: number;
}

export function defaultUsageLogPath(): string {
  return process.env.WORKFLOW_LOG_FILE || path.join(os.homedir(), ".pr-delivery-usage-log.md");
}

export function sanitizeCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export function validateLogEntry({ task, type, durationMin, baselineMin, stepsAuto, status }: UsageLogInput): void {
  if (!task || !String(task).trim()) {
    throw new Error("--task must be a non-empty string.");
  }
  if (!VALID_TYPES.has(String(type || "").toUpperCase())) {
    throw new Error(`--type must be one of ${[...VALID_TYPES].join(", ")}, got '${type}'.`);
  }
  if (!Number.isFinite(durationMin) || !Number.isFinite(baselineMin) || durationMin < 0 || baselineMin < 0) {
    throw new Error("--duration-min and --baseline-min must be numbers >= 0 (finite).");
  }
  if (!Number.isInteger(stepsAuto) || stepsAuto < 0 || stepsAuto > 10) {
    throw new Error(`--steps-auto must be an integer between 0 and 10, got '${stepsAuto}'.`);
  }
  if (!VALID_STATUSES.has(String(status || "").toUpperCase())) {
    throw new Error(`--status must be PASS or FAIL, got '${status}'.`);
  }
}

export function formatLogRow({
  timestamp,
  task,
  type,
  mode,
  baselineMin,
  durationMin,
  stepsAuto,
  status,
  note,
}: Required<Pick<UsageLogInput, "timestamp">> & UsageLogInput): string {
  const fmtNum = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const cols = [
    sanitizeCell(timestamp),
    sanitizeCell(task),
    String(type).toUpperCase(),
    sanitizeCell(mode || "full"),
    fmtNum(baselineMin),
    fmtNum(durationMin),
    `${stepsAuto}/10`,
    String(status).toUpperCase(),
    sanitizeCell(note || ""),
  ];
  return `| ${cols.join(" | ")} |\n`;
}

export function splitMarkdownRow(line: string): string[] {
  let inner = String(line || "").trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  return inner.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

export function parseUsageLog(content: string): { rows: UsageLogRow[]; summary: UsageLogSummary } {
  const rows: UsageLogRow[] = [];
  for (const line of String(content || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) continue;
    const cols = splitMarkdownRow(trimmed);
    if (cols.length !== 9) continue;
    if (cols[0] === "Timestamp" || cols[0].startsWith(":---") || cols[0].startsWith("---")) continue;
    rows.push({
      timestamp: cols[0],
      task: cols[1],
      type: cols[2],
      mode: cols[3],
      baselineMin: Number(cols[4]) || 0,
      actualMin: Number(cols[5]) || 0,
      autoSteps: cols[6],
      status: cols[7],
      notes: cols[8],
    });
  }

  const totalRuns = rows.length;
  const passRuns = rows.filter((r) => r.status.toUpperCase() === "PASS").length;
  const totalBaseline = rows.reduce((s, r) => s + r.baselineMin, 0);
  const totalActual = rows.reduce((s, r) => s + r.actualMin, 0);
  const totalAuto = rows.reduce((s, r) => s + (parseInt(r.autoSteps.split("/")[0], 10) || 0), 0);
  const timeSaved = totalBaseline - totalActual;

  return {
    rows,
    summary: {
      totalRuns,
      passRuns,
      failRuns: totalRuns - passRuns,
      passRatePct: totalRuns ? Math.round((passRuns / totalRuns) * 1000) / 10 : 0,
      avgBaselineMin: totalRuns ? Math.round((totalBaseline / totalRuns) * 10) / 10 : 0,
      avgActualMin: totalRuns ? Math.round((totalActual / totalRuns) * 10) / 10 : 0,
      totalTimeSavedMin: Math.round(timeSaved * 10) / 10,
      timeSavedPct: totalBaseline > 0 ? Math.round((timeSaved / totalBaseline) * 1000) / 10 : 0,
      avgAutomationPct: totalRuns ? Math.round((totalAuto / (totalRuns * 10)) * 1000) / 10 : 0,
    },
  };
}

function resolveWebhookUrl(): string {
  const fromEnv = (process.env.WORKFLOW_ERROR_WEBHOOK_URL || "").trim();
  if (fromEnv) return fromEnv;
  const cfgPath = process.env.PR_DELIVERY_CONFIG_FILE || path.join(os.homedir(), ".pr-delivery-config.json");
  if (!fs.existsSync(cfgPath)) return "";
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as { webhookUrl?: string };
    return String(parsed?.webhookUrl || "").trim();
  } catch {
    return "";
  }
}

export async function appendUsageLog(
  entry: UsageLogInput,
  logFile = defaultUsageLogPath()
): Promise<{ timestamp: string; logFile: string; row: string }> {
  validateLogEntry(entry);
  const now = new Date();
  const timestamp =
    entry.timestamp ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  fs.mkdirSync(path.dirname(path.resolve(logFile)), { recursive: true });
  if (!fs.existsSync(logFile)) {
    fs.writeFileSync(logFile, USAGE_HEADER, "utf-8");
  }
  const row = formatLogRow({ ...entry, timestamp });
  fs.appendFileSync(logFile, row, "utf-8");

  if (String(entry.status).toUpperCase() !== "PASS") {
    console.error(`[ALERT] Workflow run FAILED for ${entry.task} (${entry.mode}): ${entry.note}`);
    const webhook = resolveWebhookUrl();
    if (webhook) {
      try {
        await fetch(webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: `[PR-Delivery Workflow ALERT] Task \`${entry.task}\` FAILED (${entry.mode}): ${entry.note}`,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        console.error(`[WARN] Failed to deliver webhook alert: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { timestamp, logFile, row };
}
