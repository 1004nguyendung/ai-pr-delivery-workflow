/**
 * Shared CLI option schema, flag types, and auto-logging helpers.
 */

import type { ParseArgsConfig } from "node:util";
import { appendUsageLog, defaultUsageLogPath } from "../usage-log.js";
import { expandHomePath } from "../utils/fs-utils.js";

export const CLI_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  strict: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  staged: { type: "boolean", default: false },
  summary: { type: "boolean", default: false },
  headed: { type: "boolean", default: false },
  "require-api-calls": { type: "boolean", default: false },
  "allow-5xx": { type: "boolean", default: false },
  "allow-failed-ac": { type: "boolean", default: false },
  "allow-zero-ac": { type: "boolean", default: false },
  "allow-foreign-port": { type: "boolean", default: false },
  "skip-specs": { type: "boolean", default: false },
  resolve: { type: "boolean", default: false },
  "update-pr-body": { type: "boolean", default: false },
  cleanup: { type: "boolean", default: false },
  "env-mode": { type: "string" },
  "port-policy": { type: "string" },
  profile: { type: "string" },
  apps: { type: "string" },
  app: { type: "string", multiple: true },
  "ignore-origin": { type: "string" },
  ticket: { type: "string" },
  pr: { type: "string" },
  "github-auth": { type: "string" },
  "max-file-mb": { type: "string" },
  url: { type: "string" },
  "fe-url": { type: "string" },
  "be-url": { type: "string" },
  "fe-health-url": { type: "string" },
  "be-health-url": { type: "string" },
  "fe-cmd": { type: "string" },
  "fe-cwd": { type: "string" },
  "be-cmd": { type: "string" },
  "be-cwd": { type: "string" },
  "storage-state": { type: "string" },
  "out-dir": { type: "string" },
  out: { type: "string" },
  space: { type: "string" },
  comment: { type: "string" },
  "comment-file": { type: "string" },
  "attachments-dir": { type: "string" },
  "thread-id": { type: "string" },
  body: { type: "string" },
  hostname: { type: "string" },
  project: { type: "string" },
  port: { type: "string" },
  "log-file": { type: "string" },
  "auto-log-task": { type: "string" },
  task: { type: "string" },
  type: { type: "string" },
  mode: { type: "string" },
  "baseline-min": { type: "string" },
  "duration-min": { type: "string" },
  "steps-auto": { type: "string" },
  status: { type: "string" },
  note: { type: "string" },
} satisfies NonNullable<ParseArgsConfig["options"]>;

export type CliFlags = {
  help?: boolean;
  strict?: boolean;
  json?: boolean;
  staged?: boolean;
  summary?: boolean;
  headed?: boolean;
  "require-api-calls"?: boolean;
  "allow-5xx"?: boolean;
  "allow-failed-ac"?: boolean;
  "allow-zero-ac"?: boolean;
  "allow-foreign-port"?: boolean;
  "skip-specs"?: boolean;
  resolve?: boolean;
  "update-pr-body"?: boolean;
  cleanup?: boolean;
  "env-mode"?: string;
  "port-policy"?: string;
  profile?: string;
  apps?: string;
  app?: string[];
  "ignore-origin"?: string;
  ticket?: string;
  pr?: string;
  "github-auth"?: string;
  "max-file-mb"?: string;
  url?: string;
  "fe-url"?: string;
  "be-url"?: string;
  "fe-health-url"?: string;
  "be-health-url"?: string;
  "fe-cmd"?: string;
  "fe-cwd"?: string;
  "be-cmd"?: string;
  "be-cwd"?: string;
  "storage-state"?: string;
  "out-dir"?: string;
  out?: string;
  space?: string;
  comment?: string;
  "comment-file"?: string;
  "attachments-dir"?: string;
  "thread-id"?: string;
  body?: string;
  hostname?: string;
  project?: string;
  port?: string;
  "log-file"?: string;
  "auto-log-task"?: string;
  task?: string;
  type?: string;
  mode?: string;
  "baseline-min"?: string;
  "duration-min"?: string;
  "steps-auto"?: string;
  status?: string;
  note?: string;
};

export function parseCsvOrigins(raw: string | undefined): string[] {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function emitAutoLog(
  flags: CliFlags,
  mode: string,
  status: "PASS" | "FAIL",
  note: string,
  elapsedMs?: number
): Promise<void> {
  const taskRef = String(flags["auto-log-task"] || process.env.PR_DELIVERY_AUTO_LOG_TASK || "").trim();
  if (!taskRef) return;
  const computedMin =
    flags["duration-min"] !== undefined
      ? Number(flags["duration-min"])
      : elapsedMs !== undefined
        ? Math.max(0.1, Math.round((elapsedMs / 60000) * 10) / 10)
        : 0;
  try {
    await appendUsageLog(
      {
        task: taskRef,
        type: flags.type || "FULLSTACK",
        mode,
        baselineMin: Number(flags["baseline-min"] ?? 0),
        durationMin: computedMin,
        stepsAuto: flags["steps-auto"] !== undefined ? Number(flags["steps-auto"]) : null,
        status,
        note,
      },
      flags["log-file"] ? expandHomePath(flags["log-file"]) : defaultUsageLogPath()
    );
  } catch (err) {
    console.error(`[WARN] Failed to auto-log ${status}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function emitFailureAutoLog(flags: CliFlags, mode: string, note: string, elapsedMs?: number): Promise<void> {
  return emitAutoLog(flags, mode, "FAIL", note, elapsedMs);
}
