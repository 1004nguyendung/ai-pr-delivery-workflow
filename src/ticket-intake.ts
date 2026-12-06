/**
 * Generic Issue/Ticket Intake Client (Backlog API v2).
 * Zero external dependencies — uses Node.js 20+ native fetch.
 * Strict security: validates Backlog hostnames, never logs or leaks API keys in errors.
 */

import fs from "node:fs";
import path from "node:path";

const ALLOWED_BACKLOG_SUFFIXES = [".backlog.com", ".backlog.jp", ".backlogtool.com"] as const;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface BacklogTarget {
  spaceHost: string;
  spaceOrigin: string;
  issueKey: string;
}

export interface TicketAttachment {
  id: number;
  name: string;
  size: number;
  localPath?: string;
  skippedReason?: string;
}

export interface TicketChildIssue {
  issueKey: string;
  summary: string;
  issueType: string;
  status: string;
  assignee: string;
}

export interface TicketComment {
  id?: number;
  author: string;
  created: string;
  content: string;
  changes: string[];
}

export interface NormalizedTicket {
  provider: "backlog";
  issueKey: string;
  url: string;
  summary: string;
  issueType: string;
  status: string;
  priority: string;
  assignee: string;
  reporter: string;
  parentIssueId?: number | null;
  categories?: string[];
  milestones?: string[];
  versions?: string[];
  dueDate?: string | null;
  created?: string;
  updated?: string;
  description: string;
  attachments?: TicketAttachment[];
  childIssues?: TicketChildIssue[];
  childIssuesTruncated?: boolean;
  comments?: TicketComment[];
  commentsTruncated?: boolean;
}

interface BacklogApiIssue {
  id?: number;
  issueKey?: string;
  summary?: string;
  issueType?: { name?: string };
  status?: { name?: string };
  priority?: { name?: string };
  assignee?: { name?: string } | null;
  createdUser?: { name?: string } | null;
  parentIssueId?: number | null;
  category?: Array<{ name: string }>;
  milestone?: Array<{ name: string }>;
  versions?: Array<{ name: string }>;
  dueDate?: string | null;
  created?: string;
  updated?: string;
  description?: string | null;
  attachments?: Array<{ id: number; name: string; size: number }>;
}

interface BacklogApiComment {
  id?: number;
  content?: string | null;
  created?: string;
  createdUser?: { name?: string } | null;
  changeLog?: Array<{ field: string; originalValue?: string | null; newValue?: string | null }>;
}

export function isValidBacklogHost(hostname: string): boolean {
  const h = String(hostname || "").trim().toLowerCase();
  return ALLOWED_BACKLOG_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length);
}

export function parseBacklogTarget(rawInput: string | undefined, defaultSpaceHost = ""): BacklogTarget {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    throw new Error("Ticket URL or issue key is required (e.g. https://<space>.backlog.com/view/PROJ-123).");
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid ticket URL: '${trimmed}'`);
    }
    if (!isValidBacklogHost(parsed.hostname)) {
      throw new Error(
        `Unsupported host '${parsed.hostname}'. Expected *.backlog.com, *.backlog.jp, or *.backlogtool.com.`
      );
    }
    const m = parsed.pathname.match(/\/view\/([A-Za-z0-9_]+-\d+)/);
    if (!m) {
      throw new Error(`Could not extract Backlog issue key from URL path '${parsed.pathname}' (expected /view/KEY-123).`);
    }
    return {
      spaceHost: parsed.hostname.toLowerCase(),
      spaceOrigin: `https://${parsed.hostname.toLowerCase()}`,
      issueKey: m[1].toUpperCase(),
    };
  }

  const keyMatch = trimmed.match(/^([A-Za-z0-9_]+-\d+)$/);
  if (!keyMatch) {
    throw new Error(`Invalid Backlog target '${trimmed}'. Pass a full URL or an issue key like PROJ-123.`);
  }
  const host = String(defaultSpaceHost || process.env.BACKLOG_SPACE_HOST || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  if (!isValidBacklogHost(host)) {
    throw new Error(
      `Issue key '${keyMatch[1]}' requires --space <your-space>.backlog.com (or configured backlogSpaceHost).`
    );
  }
  return {
    spaceHost: host,
    spaceOrigin: `https://${host}`,
    issueKey: keyMatch[1].toUpperCase(),
  };
}

export function resolveBacklogApiKey(config?: { integrations?: { backlogApiKey?: string } } | null): string {
  const key = String(process.env.BACKLOG_API_KEY || config?.integrations?.backlogApiKey || "").trim();
  if (!key) {
    throw new Error(
      "Missing Backlog API key. Set BACKLOG_API_KEY env var or save it in ~/.pr-delivery-config.json (via Console Realtime Env -> Advanced Settings)."
    );
  }
  return key;
}

async function backlogGetJson<T>(
  spaceOrigin: string,
  apiPath: string,
  apiKey: string,
  queryParams: Record<string, string | number | Array<string | number>> = {}
): Promise<T> {
  const url = new URL(`${spaceOrigin}${apiPath}`);
  url.searchParams.set("apiKey", apiKey);
  for (const [k, v] of Object.entries(queryParams)) {
    if (Array.isArray(v)) {
      for (const item of v) url.searchParams.append(k, String(item));
    } else if (v !== undefined && v !== null && v !== "") {
      url.searchParams.set(k, String(v));
    }
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Backlog request failed for ${apiPath}: ${msg.replaceAll(apiKey, "[REDACTED]")}`);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as { errors?: Array<{ message: string }> };
      detail = errJson?.errors?.map((e) => e.message).join("; ") || "";
    } catch {
      // ignore non-JSON body
    }
    throw new Error(`Backlog API HTTP ${res.status} on ${apiPath}${detail ? `: ${detail}` : ""}`);
  }
  return (await res.json()) as T;
}

async function fetchAllBacklogComments(
  spaceOrigin: string,
  issueKey: string,
  apiKey: string,
  maxPages = 5
): Promise<{ comments: BacklogApiComment[]; truncated: boolean }> {
  const all: BacklogApiComment[] = [];
  const seenIds = new Set<number>();
  let minId: number | undefined;
  let truncated = false;
  const pageSize = 100;

  for (let page = 0; page < maxPages; page++) {
    const params: Record<string, string | number> = { count: pageSize, order: "asc" };
    if (minId !== undefined) params.minId = minId;
    const batch = await backlogGetJson<BacklogApiComment[]>(
      spaceOrigin,
      `/api/v2/issues/${encodeURIComponent(issueKey)}/comments`,
      apiKey,
      params
    );
    if (!Array.isArray(batch) || batch.length === 0) break;

    let added = 0;
    let lastId: number | undefined;
    for (const c of batch) {
      if (typeof c.id === "number") {
        lastId = c.id;
        if (seenIds.has(c.id)) continue;
        seenIds.add(c.id);
      }
      all.push(c);
      added += 1;
    }

    if (batch.length < pageSize || added === 0 || lastId === undefined) break;
    // Pass lastId (not lastId + 1) so both exclusive (> minId) and inclusive (>= minId) API behavior
    // never skips a comment; seenIds handles any boundary overlap cleanly.
    minId = lastId;
    if (page === maxPages - 1) truncated = true;
  }

  return { comments: all, truncated };
}

const UPLOAD_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".json": "application/json",
  ".md": "text/markdown",
  ".srt": "text/plain",
};

export async function uploadBacklogSpaceAttachment(
  target: BacklogTarget,
  apiKey: string,
  filePath: string,
  { baseOrigin }: { baseOrigin?: string } = {}
): Promise<TicketAttachment> {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Attachment file not found: ${absPath}`);
  }
  const buf = fs.readFileSync(absPath);
  const fileName = path.basename(absPath);
  const ext = path.extname(fileName).toLowerCase();
  const mime = UPLOAD_MIME_BY_EXT[ext] || "application/octet-stream";

  const origin = baseOrigin || target.spaceOrigin;
  const apiPath = "/api/v2/space/attachment";
  const url = new URL(`${origin}${apiPath}`);
  url.searchParams.set("apiKey", apiKey);

  const form = new FormData();
  form.append("file", new Blob([buf], { type: mime }), fileName);

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "POST",
      headers: { Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(90000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Backlog upload failed for '${fileName}': ${msg.replaceAll(apiKey, "[REDACTED]")}`);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as { errors?: Array<{ message: string }> };
      detail = errJson?.errors?.map((e) => e.message).join("; ") || "";
    } catch {
      // ignore non-JSON body
    }
    throw new Error(`Backlog API HTTP ${res.status} uploading '${fileName}' on ${apiPath}${detail ? `: ${detail}` : ""}`);
  }

  const uploaded = (await res.json()) as { id?: number; name?: string; size?: number };
  if (typeof uploaded.id !== "number") {
    throw new Error(`Backlog upload did not return attachment ID for '${fileName}'.`);
  }
  return {
    id: uploaded.id,
    name: uploaded.name || fileName,
    size: typeof uploaded.size === "number" ? uploaded.size : buf.length,
  };
}

export async function postBacklogComment(
  target: BacklogTarget,
  apiKey: string,
  content: string,
  { attachmentIds = [], baseOrigin }: { attachmentIds?: number[]; baseOrigin?: string } = {}
): Promise<{ id: number | null; created: string; url: string }> {
  const bodyText = String(content || "").trim();
  if (!bodyText) {
    throw new Error("Backlog comment content must not be empty.");
  }
  const origin = baseOrigin || target.spaceOrigin;
  const apiPath = `/api/v2/issues/${encodeURIComponent(target.issueKey)}/comments`;
  const url = new URL(`${origin}${apiPath}`);
  url.searchParams.set("apiKey", apiKey);

  const formBody = new URLSearchParams();
  formBody.set("content", bodyText);
  for (const id of attachmentIds) {
    if (Number.isInteger(id) && id > 0) {
      formBody.append("attachmentId[]", String(id));
    }
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Backlog request failed for ${apiPath}: ${msg.replaceAll(apiKey, "[REDACTED]")}`);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as { errors?: Array<{ message: string }> };
      detail = errJson?.errors?.map((e) => e.message).join("; ") || "";
    } catch {
      // ignore non-JSON body
    }
    throw new Error(`Backlog API HTTP ${res.status} on ${apiPath}${detail ? `: ${detail}` : ""}`);
  }

  const created = (await res.json()) as { id?: number; created?: string };
  const id = typeof created.id === "number" ? created.id : null;
  return {
    id,
    created: created.created || "",
    url: id ? `${target.spaceOrigin}/view/${target.issueKey}#comment-${id}` : `${target.spaceOrigin}/view/${target.issueKey}`,
  };
}

export async function fetchBacklogTicket(
  target: BacklogTarget,
  apiKey: string,
  { baseOrigin }: { baseOrigin?: string } = {}
): Promise<NormalizedTicket> {
  const { issueKey } = target;
  const origin = baseOrigin || target.spaceOrigin;
  const [issue, commentPage] = await Promise.all([
    backlogGetJson<BacklogApiIssue>(origin, `/api/v2/issues/${encodeURIComponent(issueKey)}`, apiKey),
    fetchAllBacklogComments(origin, issueKey, apiKey),
  ]);
  const rawComments = commentPage.comments;

  const childIssues: TicketChildIssue[] = [];
  let childIssuesTruncated = false;
  if (issue?.id) {
    const pageSize = 100;
    const maxChildPages = 3;
    for (let page = 0; page < maxChildPages; page++) {
      try {
        const kids = await backlogGetJson<BacklogApiIssue[]>(origin, "/api/v2/issues", apiKey, {
          "parentIssueId[]": [issue.id],
          count: pageSize,
          offset: page * pageSize,
        });
        if (!Array.isArray(kids) || kids.length === 0) break;
        for (const k of kids) {
          childIssues.push({
            issueKey: k.issueKey || "",
            summary: k.summary || "",
            issueType: k.issueType?.name || "",
            status: k.status?.name || "",
            assignee: k.assignee?.name || "Unassigned",
          });
        }
        if (kids.length < pageSize) break;
        if (page === maxChildPages - 1) childIssuesTruncated = true;
      } catch {
        break;
      }
    }
  }

  const comments: TicketComment[] = (Array.isArray(rawComments) ? rawComments : [])
    .map((c) => {
      const text = String(c.content || "").trim();
      const changes = (c.changeLog || [])
        .map((ch) => `${ch.field}: ${ch.originalValue || "(empty)"} -> ${ch.newValue || "(empty)"}`)
        .filter(Boolean);
      return {
        id: c.id,
        author: c.createdUser?.name || "Unknown",
        created: c.created || "",
        content: text,
        changes,
      };
    })
    .filter((c) => c.content || c.changes.length > 0);

  return {
    provider: "backlog",
    issueKey: issue.issueKey || issueKey,
    url: `${target.spaceOrigin}/view/${issue.issueKey || issueKey}`,
    summary: issue.summary || "",
    issueType: issue.issueType?.name || "",
    status: issue.status?.name || "",
    priority: issue.priority?.name || "",
    assignee: issue.assignee?.name || "Unassigned",
    reporter: issue.createdUser?.name || "Unknown",
    parentIssueId: issue.parentIssueId || null,
    categories: (issue.category || []).map((c) => c.name),
    milestones: (issue.milestone || []).map((m) => m.name),
    versions: (issue.versions || []).map((v) => v.name),
    dueDate: issue.dueDate || null,
    created: issue.created || "",
    updated: issue.updated || "",
    description: String(issue.description || "").trim(),
    attachments: (issue.attachments || []).map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
    })),
    childIssues,
    childIssuesTruncated,
    comments,
    commentsTruncated: commentPage.truncated,
  };
}

export function sanitizeAttachmentFilename(rawName: string, fallbackId: number): string {
  const base = path.basename(String(rawName || "").replace(/\\/g, "/")).trim();
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned || `attachment-${fallbackId}`;
}

export async function downloadBacklogAttachments(
  target: BacklogTarget,
  apiKey: string,
  attachments: TicketAttachment[],
  outDir: string,
  { baseOrigin }: { baseOrigin?: string } = {}
): Promise<TicketAttachment[]> {
  if (!attachments.length) return [];
  const absDir = path.resolve(outDir);
  fs.mkdirSync(absDir, { recursive: true });
  const origin = baseOrigin || target.spaceOrigin;
  const usedNames = new Set<string>();
  const results: TicketAttachment[] = [];

  for (const att of attachments) {
    if (att.size > MAX_ATTACHMENT_BYTES) {
      results.push({
        ...att,
        skippedReason: `exceeds ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)}MB download cap`,
      });
      continue;
    }
    const apiPath = `/api/v2/issues/${encodeURIComponent(target.issueKey)}/attachments/${encodeURIComponent(String(att.id))}`;
    const url = new URL(`${origin}${apiPath}`);
    url.searchParams.set("apiKey", apiKey);

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Backlog attachment download failed for ${apiPath}: ${msg.replaceAll(apiKey, "[REDACTED]")}`);
    }

    if (!res.ok) {
      throw new Error(`Backlog API HTTP ${res.status} downloading attachment #${att.id} on ${apiPath}`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment '${att.name}' exceeded ${MAX_ATTACHMENT_BYTES} bytes safety cap.`);
    }

    const safeBase = sanitizeAttachmentFilename(att.name, att.id);
    const ext = path.extname(safeBase);
    const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
    let fileName = safeBase;
    let counter = 2;
    while (usedNames.has(fileName.toLowerCase())) {
      fileName = `${stem}_${counter}${ext}`;
      counter += 1;
    }
    usedNames.add(fileName.toLowerCase());

    const localPath = path.join(absDir, fileName);
    fs.writeFileSync(localPath, buf);
    results.push({ ...att, localPath });
  }

  return results;
}

export function formatTicketMarkdown(ticket: Partial<NormalizedTicket> & { issueKey: string; summary: string }): string {
  const lines = [
    `# [${ticket.issueKey}] ${ticket.summary}`,
    `- **URL:** ${ticket.url || ""}`,
    `- **Type:** ${ticket.issueType || "N/A"} | **Status:** ${ticket.status || "N/A"} | **Priority:** ${ticket.priority || "N/A"}`,
    `- **Assignee:** ${ticket.assignee || "Unassigned"} | **Reporter:** ${ticket.reporter || "Unknown"}`,
  ];
  if (ticket.categories?.length) lines.push(`- **Categories:** ${ticket.categories.join(", ")}`);
  if (ticket.milestones?.length) lines.push(`- **Milestones:** ${ticket.milestones.join(", ")}`);
  if (ticket.attachments?.length) {
    lines.push(
      `- **Attachments (${ticket.attachments.length}):** ${ticket.attachments
        .map((a) =>
          a.localPath
            ? `${a.name} (${a.size}B -> ${a.localPath})`
            : a.skippedReason
              ? `${a.name} (${a.size}B — skipped: ${a.skippedReason})`
              : `${a.name} (${a.size}B)`
        )
        .join(", ")}`
    );
  }

  lines.push("", "## Description", ticket.description || "_(empty)_");

  if (ticket.childIssues?.length) {
    lines.push("", `## Child Issues (${ticket.childIssues.length})`);
    for (const ch of ticket.childIssues) {
      lines.push(`- **${ch.issueKey}** [${ch.issueType} · ${ch.status}] ${ch.summary} (${ch.assignee})`);
    }
  }

  if (ticket.comments?.length) {
    const truncNote = ticket.commentsTruncated ? " — truncated at safety cap" : "";
    lines.push("", `## Comments (${ticket.comments.length}${truncNote})`);
    for (const c of ticket.comments) {
      lines.push(`### ${c.author} (${c.created})`);
      if (c.content) lines.push(c.content);
      if (c.changes.length) lines.push(`_Changes: ${c.changes.join("; ")}_`);
      lines.push("");
    }
  }

  return lines.join("\n").trim();
}
