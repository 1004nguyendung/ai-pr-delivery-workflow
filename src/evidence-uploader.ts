/**
 * Automated Evidence Uploader (Backlog Ticket Attachments + GitHub PR Native Media/Comments)
 * with safe local directory cleanup (`--cleanup`).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import { expandHomePath } from "./console/config-store.js";
import type { NetworkAuditResult, ValidatedEnvConfig } from "./env-orchestrator.js";
import type { PrTarget } from "./pr-intake.js";
import {
  postBacklogComment,
  uploadBacklogSpaceAttachment,
  type BacklogTarget,
  type TicketAttachment,
} from "./ticket-intake.js";
import { escapeMdCell, launchBrowser } from "./visual-driver.js";

const EVIDENCE_MARKER_START = "<!-- pr-delivery-evidence:start -->";
const EVIDENCE_MARKER_END = "<!-- pr-delivery-evidence:end -->";
const MAX_BACKLOG_FILE_BYTES = 10 * 1024 * 1024;
const MAX_GITHUB_FILE_BYTES = 10 * 1024 * 1024;
export const GITHUB_SUPPORTED_MEDIA_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".mov"]);

export interface EvidenceCaptureMeta {
  acId: string;
  caption: string;
  passed: boolean;
  relativePath: string;
  videoTimeSec?: number | null;
}

export interface EvidenceMetaJson {
  title?: string;
  generatedAt?: string;
  videoFile?: string | null;
  durationSec?: number;
  captures?: EvidenceCaptureMeta[];
}

export interface NetworkProofJson {
  environment?: ValidatedEnvConfig | null;
  audit?: NetworkAuditResult | null;
}

export interface CollectedEvidence {
  runDir: string;
  screenshots: string[];
  videoFile: string | null;
  meta: EvidenceMetaJson | null;
  networkProof: NetworkProofJson | null;
  evidenceTableMd: string;
}

export interface SkippedUpload {
  file: string;
  reason: string;
}

export interface BacklogEvidenceUploadResult {
  issueKey: string;
  commentId: number | null;
  commentUrl: string;
  uploaded: TicketAttachment[];
  skipped: SkippedUpload[];
}

export interface GitHubAssetUploadResult {
  uploadedUrls: Record<string, string>;
  skipped: SkippedUpload[];
}

export interface GitHubPrPostResult {
  prUrl: string;
  mode: "comment" | "pr-body";
  uploadedUrls: Record<string, string>;
  skipped: SkippedUpload[];
}

export function collectEvidenceArtifacts(runDir: string): CollectedEvidence {
  const absDir = path.resolve(expandHomePath(runDir));
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Evidence directory does not exist: ${absDir}`);
  }
  const entries = fs.readdirSync(absDir).filter((f) => !f.startsWith("."));

  const readJsonOpt = <T>(fileName: string): T | null => {
    const p = path.join(absDir, fileName);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
    } catch {
      return null;
    }
  };

  const meta = readJsonOpt<EvidenceMetaJson>("evidence-meta.json");
  const networkProof = readJsonOpt<NetworkProofJson>("network-proof.json");
  const tablePath = path.join(absDir, "evidence-table.md");
  const evidenceTableMd = fs.existsSync(tablePath) ? fs.readFileSync(tablePath, "utf-8") : "";

  const imageFiles = entries.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f)).sort();
  const orderedFromMeta = (meta?.captures || [])
    .map((c) => c.relativePath)
    .filter((f): f is string => Boolean(f) && imageFiles.includes(f));
  const screenshots = [...new Set([...orderedFromMeta, ...imageFiles])];

  const videoFile = entries.includes("demo.mp4")
    ? "demo.mp4"
    : entries.includes("demo.webm")
      ? "demo.webm"
      : meta?.videoFile && entries.includes(meta.videoFile)
        ? meta.videoFile
        : null;

  return {
    runDir: absDir,
    screenshots,
    videoFile,
    meta,
    networkProof,
    evidenceTableMd,
  };
}

export interface UploadCleanupSafetyResult {
  allowed: boolean;
  unbackedFiles: string[];
  reason: string | null;
}

export function filterGitHubUploadableFiles(
  runDir: string,
  files: string[],
  maxFileBytes = MAX_GITHUB_FILE_BYTES
): { validFiles: Array<{ rel: string; full: string }>; skipped: SkippedUpload[] } {
  const absRunDir = path.resolve(runDir);
  const validFiles: Array<{ rel: string; full: string }> = [];
  const skipped: SkippedUpload[] = [];

  for (const rel of files) {
    const full = path.join(absRunDir, rel);
    if (!fs.existsSync(full)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!GITHUB_SUPPORTED_MEDIA_EXTS.has(ext)) {
      skipped.push({
        file: rel,
        reason:
          ext === ".webm"
            ? "GitHub PR attachments do not support .webm video (install system ffmpeg to convert to .mp4)"
            : `Unsupported media file type '${ext || "(none)"}' for GitHub PR attachments`,
      });
      continue;
    }
    const size = fs.statSync(full).size;
    if (size === 0) {
      skipped.push({ file: rel, reason: "Empty file (0 bytes)" });
      continue;
    }
    if (size > maxFileBytes) {
      skipped.push({
        file: rel,
        reason: `Exceeds GitHub upload limit (${(size / (1024 * 1024)).toFixed(1)}MB > ${(maxFileBytes / (1024 * 1024)).toFixed(0)}MB)`,
      });
      continue;
    }
    validFiles.push({ rel, full });
  }

  return { validFiles, skipped };
}

export function evaluateUploadCleanupSafety({
  evidence,
  backlogResult,
  githubResult,
}: {
  evidence: CollectedEvidence;
  backlogResult: BacklogEvidenceUploadResult | null;
  githubResult: { uploadedUrls: Record<string, string>; skipped: SkippedUpload[] } | null;
}): UploadCleanupSafetyResult {
  const allMedia = [...evidence.screenshots, ...(evidence.videoFile ? [evidence.videoFile] : [])];
  if (allMedia.length === 0) {
    return { allowed: true, unbackedFiles: [], reason: null };
  }

  const backedUp = new Set<string>();
  if (backlogResult) {
    for (const u of backlogResult.uploaded) {
      if (u.localPath) backedUp.add(u.localPath);
      if (u.name) backedUp.add(u.name);
    }
  }
  if (githubResult) {
    for (const rel of Object.keys(githubResult.uploadedUrls || {})) {
      backedUp.add(rel);
    }
  }

  const unbackedFiles = allMedia.filter((rel) => !backedUp.has(rel));
  if (unbackedFiles.length > 0) {
    return {
      allowed: false,
      unbackedFiles,
      reason: `Refusing --cleanup: ${unbackedFiles.length} local media file(s) were not uploaded to any destination (${unbackedFiles.join(", ")}).`,
    };
  }
  return { allowed: true, unbackedFiles: [], reason: null };
}

export function isSafeEvidenceDir(runDir: string, evidenceRoot?: string): boolean {
  const absDir = path.resolve(runDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) return false;

  const parsed = path.parse(absDir);
  if (absDir === parsed.root) return false;
  if (absDir === path.resolve(os.homedir())) return false;
  if (absDir === path.resolve(process.cwd())) return false;
  if (fs.existsSync(path.join(absDir, ".git"))) return false;

  if (evidenceRoot) {
    const rootAbs = path.resolve(evidenceRoot);
    if (absDir.startsWith(rootAbs + path.sep)) return true;
  }

  return (
    fs.existsSync(path.join(absDir, "evidence-table.md")) ||
    fs.existsSync(path.join(absDir, "network-proof.json")) ||
    fs.existsSync(path.join(absDir, "evidence-meta.json"))
  );
}

export function cleanupEvidenceDir(runDir: string, evidenceRoot?: string): { deleted: boolean; runDir: string } {
  const absDir = path.resolve(runDir);
  if (!isSafeEvidenceDir(absDir, evidenceRoot)) {
    throw new Error(
      `Refusing to delete '${absDir}': directory is not a recognized evidence run folder (must be inside evidenceRoot or contain evidence artifacts, and never a git repo/home/cwd).`
    );
  }
  fs.rmSync(absDir, { recursive: true, force: true });
  return { deleted: true, runDir: absDir };
}

export function isGitHubAssetUploading(textareaValue: string): boolean {
  return /!\[Uploading\b[^\]]*\]\(\)/i.test(String(textareaValue || ""));
}

export function extractGitHubAssetUrl(markdownSnippet: string, hostname?: string): string | null {
  const text = String(markdownSnippet || "");
  const patterns: RegExp[] = [
    /https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9-]+/i,
    /https:\/\/github\.com\/[^/\s"'()<>]+\/[^/\s"'()<>]+\/assets\/\d+\/[A-Za-z0-9-]+/i,
    /https:\/\/(?:private-)?user-images\.githubusercontent\.com\/[^\s"'()<>]+/i,
  ];
  const cleanHost = String(hostname || "").trim().toLowerCase();
  if (cleanHost && cleanHost !== "github.com") {
    const escapedHost = cleanHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    patterns.unshift(
      new RegExp(`https://${escapedHost}/user-attachments/assets/[A-Za-z0-9-]+`, "i"),
      new RegExp(`https://${escapedHost}/storage/user/[^\\s"'()<>]+`, "i"),
      new RegExp(`https://${escapedHost}/[^/\\s"'()<>]+/[^/\\s"'()<>]+/assets/\\d+/[A-Za-z0-9-]+`, "i")
    );
  }
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[0];
  }
  return null;
}

export function renderUploadedEvidenceMarkdown({
  evidence,
  uploadedUrls = {},
  backlogCommentUrl = "",
  prUrl = "",
  target = "github",
}: {
  evidence: CollectedEvidence;
  uploadedUrls?: Record<string, string>;
  backlogCommentUrl?: string;
  prUrl?: string;
  target?: "github" | "backlog";
}): string {
  const title = evidence.meta?.title || path.basename(evidence.runDir);
  const envMeta = evidence.networkProof?.environment;
  const networkAudit = evidence.networkProof?.audit;

  const lines = [`## AC Verification & Visual Evidence — ${title}`, ""];

  if (envMeta) {
    lines.push("### Runtime Environment Proof (No Mock HTML)");
    lines.push(`- **Environment Mode:** \`${envMeta.envMode}\`${envMeta.portPolicy ? ` (Port Policy: \`${envMeta.portPolicy}\`)` : ""}`);
    const appEntries = Object.values(envMeta.apps || {});
    if (appEntries.length > 1) {
      lines.push(
        `- **Frontend Apps (${appEntries.length}):** ${appEntries.map((a) => `\`${a.id}\` (\`${a.url}\`)`).join(", ")}`
      );
    } else {
      lines.push(`- **Frontend Target URL:** \`${envMeta.feUrl}\``);
    }
    lines.push(`- **Backend Target URL:** \`${envMeta.beUrl}\``);
    if (networkAudit) {
      lines.push(
        `- **Verified Live API Calls:** \`${networkAudit.totalApiCalls}\` (Origin Integrity: ${
          networkAudit.originValid ? "✅ Verified" : "❌ Mismatch Detected"
        }, 5xx Errors: \`${networkAudit.serverErrors.length}\`)`
      );
    }
    lines.push("");
  }

  if (backlogCommentUrl && target === "github") {
    lines.push(`- **Backlog Evidence Archive (Attachments + Video):** ${backlogCommentUrl}`);
  }
  if (prUrl && target === "backlog") {
    lines.push(`- **Linked Pull Request:** ${prUrl}`);
  }

  const videoUrl = evidence.videoFile ? uploadedUrls[evidence.videoFile] : undefined;
  if (videoUrl && target === "github") {
    lines.push("", "### Recorded E2E Demo Video", "", videoUrl, "");
  } else if (evidence.videoFile) {
    lines.push(
      target === "backlog"
        ? `- **Recorded E2E Demo Video:** Attached \`${evidence.videoFile}\``
        : `- **Recorded E2E Demo Video:** \`${evidence.videoFile}\`${backlogCommentUrl ? ` *(see Backlog link above)*` : ""}`
    );
    lines.push("");
  }

  const captures: EvidenceCaptureMeta[] =
    evidence.meta?.captures && evidence.meta.captures.length > 0
      ? evidence.meta.captures
      : evidence.screenshots.map((f) => ({
          acId: f.replace(/\.(png|jpe?g|webp|gif)$/i, ""),
          caption: `Verified screenshot (${f})`,
          passed: true,
          relativePath: f,
        }));

  lines.push("| AC ID | Verification Step / Expected Outcome | Status | Evidence |");
  lines.push("| :--- | :--- | :-: | :--- |");
  for (const cap of captures) {
    const statusBadge = cap.passed ? "✅ Pass" : "❌ Fail";
    const remoteUrl = cap.relativePath ? uploadedUrls[cap.relativePath] : undefined;
    let cell = "*(no image)*";
    if (remoteUrl) {
      cell = `![${escapeMdCell(cap.acId)}](${remoteUrl})`;
    } else if (target === "backlog" && cap.relativePath) {
      cell = `Attached: \`${escapeMdCell(cap.relativePath)}\``;
    } else if (backlogCommentUrl && cap.relativePath) {
      cell = `[${escapeMdCell(cap.relativePath)} (Backlog)](${backlogCommentUrl})`;
    } else if (cap.relativePath) {
      cell = `\`${escapeMdCell(cap.relativePath)}\``;
    }
    lines.push(`| ${escapeMdCell(cap.acId)} | ${escapeMdCell(cap.caption)} | ${statusBadge} | ${cell} |`);
  }
  lines.push("");
  return lines.join("\n").trim() + "\n";
}

export async function uploadEvidenceToBacklog({
  runDir,
  target,
  apiKey,
  prUrl = "",
  baseOrigin,
  maxFileBytes = MAX_BACKLOG_FILE_BYTES,
}: {
  runDir: string;
  target: BacklogTarget;
  apiKey: string;
  prUrl?: string;
  baseOrigin?: string;
  maxFileBytes?: number;
}): Promise<BacklogEvidenceUploadResult> {
  const evidence = collectEvidenceArtifacts(runDir);
  const candidateFiles = [...evidence.screenshots, ...(evidence.videoFile ? [evidence.videoFile] : [])];
  const uploaded: TicketAttachment[] = [];
  const skipped: SkippedUpload[] = [];

  for (const rel of candidateFiles) {
    const full = path.join(evidence.runDir, rel);
    const size = fs.statSync(full).size;
    if (size === 0) {
      skipped.push({ file: rel, reason: "Empty file (0 bytes)" });
      continue;
    }
    if (size > maxFileBytes) {
      skipped.push({
        file: rel,
        reason: `Exceeds Backlog upload limit (${(size / (1024 * 1024)).toFixed(1)}MB > ${(maxFileBytes / (1024 * 1024)).toFixed(0)}MB)`,
      });
      continue;
    }
    const att = await uploadBacklogSpaceAttachment(target, apiKey, full, { baseOrigin });
    uploaded.push({ ...att, localPath: rel });
  }

  let markdown = renderUploadedEvidenceMarkdown({
    evidence,
    prUrl,
    target: "backlog",
  });
  if (skipped.length > 0) {
    markdown +=
      "\n_Skipped files: " + skipped.map((s) => `${s.file} (${s.reason})`).join("; ") + "_\n";
  }

  const comment = await postBacklogComment(target, apiKey, markdown, {
    attachmentIds: uploaded.map((u) => u.id),
    baseOrigin,
  });

  return {
    issueKey: target.issueKey,
    commentId: comment.id,
    commentUrl: comment.url,
    uploaded,
    skipped,
  };
}

export async function uploadFilesToGitHubPrViaPlaywright({
  prUrl,
  runDir,
  files,
  storageStatePath,
  headed = false,
  maxFileBytes = MAX_GITHUB_FILE_BYTES,
  onBrowserLaunch,
}: {
  prUrl: string;
  runDir: string;
  files: string[];
  storageStatePath: string;
  headed?: boolean;
  maxFileBytes?: number;
  onBrowserLaunch?: (browser: Browser | null) => void;
}): Promise<GitHubAssetUploadResult> {
  const absState = path.resolve(expandHomePath(storageStatePath));
  if (!fs.existsSync(absState)) {
    throw new Error(
      `GitHub storageState not found at '${absState}'. Run once: pr-delivery auth-save --url https://github.com/login --out ${absState}`
    );
  }

  let prHost = "github.com";
  try {
    prHost = new URL(prUrl).hostname.toLowerCase();
  } catch {
    // keep default
  }

  const uploadedUrls: Record<string, string> = {};
  const { validFiles, skipped } = filterGitHubUploadableFiles(runDir, files, maxFileBytes);

  if (validFiles.length === 0) {
    return { uploadedUrls, skipped };
  }

  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: !headed });
  onBrowserLaunch?.(browser);
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      storageState: absState,
    });
    const page = await context.newPage();
    await page.goto(prUrl, { waitUntil: "domcontentloaded", timeout: 30000 });

    const currentUrl = page.url();
    if (/\/(login|sessions|session)(\?|\/|$)/i.test(currentUrl)) {
      throw new Error(
        `[AUTH] GitHub session expired (redirected to ${currentUrl}). Re-run: pr-delivery auth-save --url https://github.com/login --out ${absState}`
      );
    }

    const textarea = page
      .locator('#new_comment_field, textarea[name="comment[body]"]')
      .first();
    await textarea.waitFor({ state: "visible", timeout: 15000 });

    const attachmentHost = page
      .locator('file-attachment:has(#new_comment_field), file-attachment:has(textarea[name="comment[body]"])')
      .first();
    const scopedFileInput = attachmentHost.locator('input[type="file"]').first();
    const fileInput =
      (await scopedFileInput.count()) > 0
        ? scopedFileInput
        : page.locator('file-attachment input[type="file"], input.manual-file-chooser[type="file"], input[type="file"]').last();

    for (const { rel, full } of validFiles) {
      await textarea.fill("");
      await fileInput.setInputFiles(full);

      const deadline = Date.now() + 60000;
      let extracted: string | null = null;
      let lastVal = "";
      while (Date.now() < deadline) {
        lastVal = await textarea.inputValue();
        if (lastVal && !isGitHubAssetUploading(lastVal)) {
          extracted = extractGitHubAssetUrl(lastVal, prHost);
          if (extracted) break;
        }
        const uploadErr = await attachmentHost
          .evaluate((el) => {
            const cls = el.className || "";
            if (/\bis-(?:failed|bad-file|too-big|empty|duplicate-filename)\b/.test(cls)) {
              return (el.querySelector(".upload-enabled, .error, [role='alert']")?.textContent || cls).trim();
            }
            return "";
          })
          .catch(() => "");
        if (uploadErr) {
          throw new Error(`GitHub rejected asset upload for '${rel}': ${uploadErr.slice(0, 160)}`);
        }
        await page.waitForTimeout(350);
      }

      if (!extracted) {
        throw new Error(
          `Timed out waiting for GitHub asset upload for '${rel}'. Last textarea state: ${lastVal.slice(0, 120) || "(empty)"}`
        );
      }
      uploadedUrls[rel] = extracted;
    }

    // Clear draft comment box so we never leave stray unsaved drafts in the browser
    await textarea.fill("");
    await context.close();
  } finally {
    onBrowserLaunch?.(null);
    await browser.close();
  }

  return { uploadedUrls, skipped };
}

export function mergePrBodyEvidence(existingBody: string, evidenceSection: string): string {
  const block = `${EVIDENCE_MARKER_START}\n${evidenceSection.trim()}\n${EVIDENCE_MARKER_END}`;
  const cleanExisting = String(existingBody || "");
  const startIdx = cleanExisting.indexOf(EVIDENCE_MARKER_START);
  const endIdx = cleanExisting.indexOf(EVIDENCE_MARKER_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = cleanExisting.slice(0, startIdx).trimEnd();
    const after = cleanExisting.slice(endIdx + EVIDENCE_MARKER_END.length).trimStart();
    return [before, block, after].filter(Boolean).join("\n\n") + "\n";
  }
  return cleanExisting.trim() ? `${cleanExisting.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

export function postEvidenceToGitHubPr({
  prTarget,
  markdown,
  updatePrBody = false,
}: {
  prTarget: PrTarget;
  markdown: string;
  updatePrBody?: boolean;
}): { mode: "comment" | "pr-body"; output: string } {
  const repoRef =
    prTarget.hostname && prTarget.hostname !== "github.com"
      ? `${prTarget.hostname}/${prTarget.owner}/${prTarget.name}`
      : `${prTarget.owner}/${prTarget.name}`;

  if (updatePrBody) {
    const viewRaw = execFileSync(
      "gh",
      ["pr", "view", String(prTarget.prNumber), "--repo", repoRef, "--json", "body"],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }
    );
    const parsed = JSON.parse(viewRaw) as { body?: string };
    const nextBody = mergePrBodyEvidence(parsed.body || "", markdown);
    const out = execFileSync(
      "gh",
      ["pr", "edit", String(prTarget.prNumber), "--repo", repoRef, "--body-file", "-"],
      { input: nextBody, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }
    );
    return { mode: "pr-body", output: out.trim() };
  }

  const out = execFileSync(
    "gh",
    ["pr", "comment", String(prTarget.prNumber), "--repo", repoRef, "--body-file", "-"],
    { input: markdown, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }
  );
  return { mode: "comment", output: out.trim() };
}
