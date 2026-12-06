/**
 * Unified Single-Stack CLI for AI PR Delivery Workflow (`pr-delivery`).
 * Thin router dispatching to modular command handlers in `src/commands/`.
 */

import { parseArgs } from "node:util";
import { cmdAuthSave } from "./commands/auth-save.js";
import { cmdIntake, cmdLog, cmdOpenSpec, cmdReply, cmdScaffold, cmdSecurity, cmdTicket } from "./commands/intake.js";
import { CLI_OPTIONS, type CliFlags } from "./commands/types.js";
import { cmdUpload } from "./commands/upload.js";
import { cmdVerify } from "./commands/verify.js";
import { startConsoleServer } from "./console/server.js";

export { writeFileAtomicSync } from "./utils/fs-utils.js";
export { hasAuthStateProgressed, isLoginPageUrl, type AuthStorageStateSnapshot } from "./visual/storage-state.js";

function printHelp(): void {
  console.log(`pr-delivery — Unified Ticket-to-PR Delivery CLI (TypeScript / Node.js ESM)

Usage:
  pr-delivery ticket <BACKLOG_URL | ISSUE_KEY> [--space <host>] [--attachments-dir <dir>] [--comment "<text>" | --comment-file <path>] [--json]
  pr-delivery intake <PR_URL | owner/repo pr_number> [--strict] [--json]
  pr-delivery reply --thread-id <PRRT_...> --body "<text>" [--resolve] [--hostname <ghes-host>] [--json]
  pr-delivery verify <script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> \\
    [--url <domain> | --fe-url <http://localhost:PORT> --be-url <BE_URL>] \\
    [--apps <advertiser,publisher,admin> [--profile <id>]] [--app <id>=<url> ...] \\
    [--port-policy <strict|ephemeral|replace>] [--allow-foreign-port] \\
    [--fe-cmd "<cmd>" --fe-cwd <dir>] [--be-cmd "<cmd>" --be-cwd <dir>] \\
    [--storage-state <site.auth.json>] [--ignore-origin <csv-origins>] \\
    [--require-api-calls] [--allow-5xx] [--allow-failed-ac] [--allow-zero-ac] [--auto-log-task <ref>] [--out-dir <dir>] [--headed]
  pr-delivery upload <evidence-dir> [--ticket <BACKLOG_URL | KEY>] [--pr <PR_URL | owner/repo#num>] \\
    [--github-auth <github.auth.json>] [--max-file-mb <n>] [--update-pr-body] [--cleanup] [--headed] [--json]
  pr-delivery openspec <list|validate|scaffold|init-local|archive> [changeId] [--project <dir>] [--out <verify.mjs>] [--skip-specs] [--json]
  pr-delivery scaffold <spec.md> --out <verify.mjs>
  pr-delivery auth-save --url <login-url> --out <site.auth.json>
  pr-delivery security [--staged] [--json] [--auto-log-task <ref>] [dir]
  pr-delivery log --summary [--json] [--log-file <path>]
  pr-delivery log --task <ref> --type <FE|BE|FULLSTACK> --mode <mode> \\
    --baseline-min <n> --duration-min <n> [--steps-auto <0-10>] --status <PASS|FAIL> --note "<text>"
  pr-delivery console [--port 4310]`);
}

export async function runCli(argv = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: CLI_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const flags = values as CliFlags;
  const cmd = positionals[0];
  const rest = positionals.slice(1);

  if (!cmd || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "ticket") return cmdTicket(rest, flags);
  if (cmd === "intake") return cmdIntake(rest, flags);
  if (cmd === "reply") return cmdReply(flags);
  if (cmd === "openspec") return cmdOpenSpec(rest, flags);
  if (cmd === "security") return cmdSecurity(rest, flags);
  if (cmd === "log") return cmdLog(flags);
  if (cmd === "scaffold") return cmdScaffold(rest, flags);
  if (cmd === "auth-save") return cmdAuthSave(flags);
  if (cmd === "verify") return cmdVerify(rest, flags);
  if (cmd === "upload") return cmdUpload(rest, flags);
  if (cmd === "console") {
    const rawPort = flags.port ?? process.env.PORT ?? "4310";
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid --port '${rawPort}'. Expected an integer between 1 and 65535.`);
    }
    startConsoleServer(port);
    return;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'pr-delivery --help'.`);
}
