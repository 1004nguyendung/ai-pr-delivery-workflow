/**
 * CLI handler for `pr-delivery upload` (Backlog attachments + GitHub PR inline evidence + safe cleanup).
 */

import fs from "node:fs";
import path from "node:path";
import type { Browser } from "playwright-core";
import { loadConfig } from "../console/config-store.js";
import {
  cleanupEvidenceDir,
  collectEvidenceArtifacts,
  evaluateUploadCleanupSafety,
  postEvidenceToGitHubPr,
  renderUploadedEvidenceMarkdown,
  uploadEvidenceToBacklog,
  uploadFilesToGitHubPrViaPlaywright,
  type BacklogEvidenceUploadResult,
} from "../evidence-uploader.js";
import { parsePrTarget } from "../pr-intake.js";
import { parseBacklogTarget, resolveBacklogApiKey } from "../ticket-intake.js";
import { expandHomePath } from "../utils/fs-utils.js";
import type { CliFlags } from "./types.js";

export async function cmdUpload(positional: string[], flags: CliFlags): Promise<void> {
  const runDir = positional[0];
  if (!runDir) {
    throw new Error(
      "Usage: pr-delivery upload <evidence-dir> [--ticket <BACKLOG_URL|KEY>] [--pr <PR_URL|owner/repo#num>] [--github-auth <path>] [--update-pr-body] [--cleanup]"
    );
  }
  const ticketRef = String(flags.ticket || "").trim();
  const prRef = String(flags.pr || "").trim();
  if (!ticketRef && !prRef) {
    throw new Error("Specify at least one upload destination: --ticket <BACKLOG_URL|KEY> and/or --pr <PR_URL|owner/repo#num>.");
  }

  const maxFileBytes = flags["max-file-mb"]
    ? (() => {
        const mb = Number(flags["max-file-mb"]);
        if (!Number.isFinite(mb) || mb <= 0) {
          throw new Error(`Invalid --max-file-mb '${flags["max-file-mb"]}'. Expected a positive number.`);
        }
        return Math.round(mb * 1024 * 1024);
      })()
    : undefined;

  const cfg = loadConfig();
  const evidence = collectEvidenceArtifacts(runDir);
  const prTarget = prRef ? parsePrTarget(prRef) : null;
  const prUrl = prTarget
    ? `https://${prTarget.hostname || "github.com"}/${prTarget.owner}/${prTarget.name}/pull/${prTarget.prNumber}`
    : "";

  let activeBrowser: Browser | null = null;
  let signalCleaning = false;
  const handleSignal = (sig: NodeJS.Signals): void => {
    if (signalCleaning) return;
    signalCleaning = true;
    console.error(`[STOP] Received ${sig}; closing Playwright upload browser...`);
    Promise.resolve()
      .then(async () => {
        if (activeBrowser) {
          try {
            await activeBrowser.close();
          } catch {
            // best-effort close
          }
        }
      })
      .finally(() => {
        process.exit(sig === "SIGINT" ? 130 : 143);
      });
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    let backlogResult: BacklogEvidenceUploadResult | null = null;
    if (ticketRef) {
      const target = parseBacklogTarget(ticketRef, flags.space || cfg.integrations?.backlogSpaceHost);
      const apiKey = resolveBacklogApiKey(cfg);
      if (!flags.json) {
        console.log(`[PHASE] Uploading evidence attachments to Backlog ticket ${target.issueKey}`);
      }
      backlogResult = await uploadEvidenceToBacklog({
        runDir: evidence.runDir,
        target,
        apiKey,
        prUrl,
        ...(maxFileBytes ? { maxFileBytes } : {}),
      });
      if (!flags.json) {
        console.log(
          `[OK] Backlog uploaded ${backlogResult.uploaded.length} file(s) -> ${backlogResult.commentUrl}`
        );
        for (const s of backlogResult.skipped) {
          console.log(`[WARN] Backlog skipped ${s.file}: ${s.reason}`);
        }
      }
    }

    let githubResult: {
      prUrl: string;
      mode: "comment" | "pr-body";
      uploadedCount: number;
      uploadedUrls: Record<string, string>;
      skipped: Array<{ file: string; reason: string }>;
      output: string;
    } | null = null;

    if (prTarget) {
      const explicitAuth = expandHomePath(flags["github-auth"]);
      const configuredAuth = expandHomePath(process.env.PR_DELIVERY_GITHUB_AUTH || cfg.integrations?.githubAuthState);
      const authPath = explicitAuth || (configuredAuth && fs.existsSync(configuredAuth) ? configuredAuth : "");
      if (!authPath && !flags.json) {
        if (!explicitAuth && configuredAuth && !fs.existsSync(configuredAuth)) {
          console.log(
            `[WARN] Configured GitHub auth state not found at '${configuredAuth}'; skipping inline PR media upload.`
          );
        } else if (evidence.screenshots.length > 0 || evidence.videoFile) {
          console.log(
            "[WARN] No GitHub auth state configured (run Save GitHub Auth or pass --github-auth); posting Markdown table without inline PR media."
          );
        }
      }

      let uploadedUrls: Record<string, string> = {};
      let skipped: Array<{ file: string; reason: string }> = [];

      if (authPath) {
        const filesToUpload = [...evidence.screenshots, ...(evidence.videoFile ? [evidence.videoFile] : [])];
        if (!flags.json) {
          console.log(`[PHASE] Uploading ${filesToUpload.length} inline asset(s) to GitHub PR ${prUrl}`);
        }
        const assetRes = await uploadFilesToGitHubPrViaPlaywright({
          prUrl,
          runDir: evidence.runDir,
          files: filesToUpload,
          storageStatePath: authPath,
          headed: Boolean(flags.headed),
          ...(maxFileBytes ? { maxFileBytes } : {}),
          onBrowserLaunch: (b) => {
            activeBrowser = b;
          },
        });
        uploadedUrls = assetRes.uploadedUrls;
        skipped = assetRes.skipped;
        if (!flags.json) {
          console.log(`[OK] GitHub uploaded ${Object.keys(uploadedUrls).length} inline asset(s)`);
          for (const s of skipped) {
            console.log(`[WARN] GitHub skipped ${s.file}: ${s.reason}`);
          }
        }
      }

      const prMarkdown = renderUploadedEvidenceMarkdown({
        evidence,
        uploadedUrls,
        backlogCommentUrl: backlogResult?.commentUrl || "",
        target: "github",
      });

      if (!flags.cleanup && (Object.keys(uploadedUrls).length > 0 || Boolean(backlogResult?.commentUrl))) {
        fs.writeFileSync(path.join(evidence.runDir, "evidence-table.md"), prMarkdown, "utf-8");
      }

      if (!flags.json) {
        console.log(
          `[PHASE] Posting evidence table to GitHub PR ${prTarget.owner}/${prTarget.name}#${prTarget.prNumber} (${flags["update-pr-body"] ? "pr-body" : "comment"})`
        );
      }
      const posted = postEvidenceToGitHubPr({
        prTarget,
        markdown: prMarkdown,
        updatePrBody: Boolean(flags["update-pr-body"]),
      });
      githubResult = {
        prUrl,
        mode: posted.mode,
        uploadedCount: Object.keys(uploadedUrls).length,
        uploadedUrls,
        skipped,
        output: posted.output,
      };
    }

    let cleanedUp = false;
    let cleanupSkippedReason: string | null = null;
    if (flags.cleanup) {
      const cleanupSafety = evaluateUploadCleanupSafety({
        evidence,
        backlogResult,
        githubResult,
      });
      if (!cleanupSafety.allowed) {
        cleanupSkippedReason = cleanupSafety.reason;
        if (!flags.json) {
          console.log(`[WARN] ${cleanupSafety.reason} Local folder preserved at ${evidence.runDir}`);
        }
      } else {
        if (!flags.json) {
          console.log(`[PHASE] Cleaning up local evidence folder ${evidence.runDir}`);
        }
        cleanupEvidenceDir(evidence.runDir, cfg.evidenceRoot);
        cleanedUp = true;
      }
    }

    const summary = {
      runDir: evidence.runDir,
      backlog: backlogResult,
      github: githubResult,
      cleanedUp,
      ...(cleanupSkippedReason ? { cleanupSkippedReason } : {}),
    };

    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`[PASS] Evidence upload completed${cleanedUp ? " and local folder cleaned up" : ""}!`);
      if (backlogResult) console.log("  Backlog:", backlogResult.commentUrl);
      if (githubResult) console.log("  GitHub PR:", githubResult.output || githubResult.prUrl);
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  }
}
