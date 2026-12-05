/**
 * Generic Issue/Ticket Intake Client (Backlog API v2).
 * Zero external dependencies — uses Node.js 20+ native fetch.
 * Strict security: validates Backlog hostnames, never logs or leaks API keys in errors.
 */

const ALLOWED_BACKLOG_SUFFIXES = [".backlog.com", ".backlog.jp", ".backlogtool.com"];

export function isValidBacklogHost(hostname) {
  const h = String(hostname || "").trim().toLowerCase();
  return ALLOWED_BACKLOG_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length);
}

export function parseBacklogTarget(rawInput, defaultSpaceHost = "") {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    throw new Error("Ticket URL or issue key is required (e.g. https://<space>.backlog.com/view/PROJ-123).");
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    let parsed;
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

export function resolveBacklogApiKey(config = null) {
  const key = String(process.env.BACKLOG_API_KEY || config?.integrations?.backlogApiKey || "").trim();
  if (!key) {
    throw new Error(
      "Missing Backlog API key. Set BACKLOG_API_KEY env var or save it in ~/.pr-delivery-config.json (via Console Realtime Env -> Advanced Settings)."
    );
  }
  return key;
}

async function backlogGetJson(spaceOrigin, apiPath, apiKey, queryParams = {}) {
  const url = new URL(`${spaceOrigin}${apiPath}`);
  url.searchParams.set("apiKey", apiKey);
  for (const [k, v] of Object.entries(queryParams)) {
    if (Array.isArray(v)) {
      for (const item of v) url.searchParams.append(k, String(item));
    } else if (v !== undefined && v !== null && v !== "") {
      url.searchParams.set(k, String(v));
    }
  }

  let res;
  try {
    res = await fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new Error(`Backlog request failed for ${apiPath}: ${err.message}`);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = await res.json();
      detail = errJson?.errors?.map((e) => e.message).join("; ") || "";
    } catch {
      // ignore non-JSON body
    }
    throw new Error(`Backlog API HTTP ${res.status} on ${apiPath}${detail ? `: ${detail}` : ""}`);
  }
  return res.json();
}

export async function fetchBacklogTicket(target, apiKey) {
  const { spaceOrigin, issueKey } = target;
  const [issue, rawComments] = await Promise.all([
    backlogGetJson(spaceOrigin, `/api/v2/issues/${encodeURIComponent(issueKey)}`, apiKey),
    backlogGetJson(spaceOrigin, `/api/v2/issues/${encodeURIComponent(issueKey)}/comments`, apiKey, {
      count: 50,
      order: "asc",
    }),
  ]);

  let childIssues = [];
  if (issue?.id) {
    try {
      const kids = await backlogGetJson(spaceOrigin, "/api/v2/issues", apiKey, {
        "parentIssueId[]": [issue.id],
        count: 50,
      });
      if (Array.isArray(kids)) {
        childIssues = kids.map((k) => ({
          issueKey: k.issueKey,
          summary: k.summary,
          issueType: k.issueType?.name || "",
          status: k.status?.name || "",
          assignee: k.assignee?.name || "Unassigned",
        }));
      }
    } catch {
      childIssues = [];
    }
  }

  const comments = (Array.isArray(rawComments) ? rawComments : [])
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
    url: `${spaceOrigin}/view/${issue.issueKey || issueKey}`,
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
    comments,
  };
}

export function formatTicketMarkdown(ticket) {
  const lines = [
    `# [${ticket.issueKey}] ${ticket.summary}`,
    `- **URL:** ${ticket.url}`,
    `- **Type:** ${ticket.issueType || "N/A"} | **Status:** ${ticket.status || "N/A"} | **Priority:** ${ticket.priority || "N/A"}`,
    `- **Assignee:** ${ticket.assignee} | **Reporter:** ${ticket.reporter}`,
  ];
  if (ticket.categories?.length) lines.push(`- **Categories:** ${ticket.categories.join(", ")}`);
  if (ticket.milestones?.length) lines.push(`- **Milestones:** ${ticket.milestones.join(", ")}`);
  if (ticket.attachments?.length) {
    lines.push(`- **Attachments (${ticket.attachments.length}):** ${ticket.attachments.map((a) => `${a.name} (${a.size}B)`).join(", ")}`);
  }

  lines.push("", "## Description", ticket.description || "_(empty)_");

  if (ticket.childIssues?.length) {
    lines.push("", `## Child Issues (${ticket.childIssues.length})`);
    for (const ch of ticket.childIssues) {
      lines.push(`- **${ch.issueKey}** [${ch.issueType} · ${ch.status}] ${ch.summary} (${ch.assignee})`);
    }
  }

  if (ticket.comments?.length) {
    lines.push("", `## Comments (${ticket.comments.length})`);
    for (const c of ticket.comments) {
      lines.push(`### ${c.author} (${c.created})`);
      if (c.content) lines.push(c.content);
      if (c.changes.length) lines.push(`_Changes: ${c.changes.join("; ")}_`);
      lines.push("");
    }
  }

  return lines.join("\n").trim();
}
