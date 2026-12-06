/**
 * Step 1 PR Intake, GraphQL Review Thread Triage & Hard Gate Evaluator.
 * Strict TypeScript (uses `gh api graphql`, zero Python/Bash wrappers).
 */

import { execFileSync } from "node:child_process";

const FE_FILE_RE = /\.(tsx|jsx|css|scss|sass|less|vue|svelte|html|astro|ejs|hbs|pug)$|(?:^|\/)public\/.*\.(js|mjs|ts)$/i;
const AC_RE =
  /\bAC[-_ ]?\d+|(?:^|\n)\s*(?:#{1,6}\s+|\*\*|__)?Acceptance Criteria(?:\*\*|__)?\s*(?:$|\n|:)/im;
const NON_VISUAL_RE = /Visual\s+Impact\s*:\s*None\b/i;
const EVIDENCE_MARKER_RE = /<!--\s*pr-delivery-evidence:start\s*-->/i;
const NON_SCREENSHOT_IMG_URL_RE =
  /(?:img\.shields\.io|shields\.io\/badge|badgen\.net|badge\.svg|\/actions\/workflows\/[^/\s)]+\/badge|sonarcloud\.io\/api\/project_badges|codecov\.io\/[^)\s]*badge|avatars\.githubusercontent\.com|vercel\.com\/button)/i;
const KNOWN_BOT_LOGINS = new Set([
  "coderabbitai",
  "vercel",
  "netlify",
  "sonarcloud",
  "codecov",
  "github-actions",
  "dependabot",
  "renovate",
  "mergify",
  "copilot",
  "gemini-code-assist",
  "cubic-dev-ai",
  "cursor",
]);

export function isBotComment(comment: GraphqlPrComment | null | undefined): boolean {
  if (!comment) return false;
  if (EVIDENCE_MARKER_RE.test(String(comment.body || ""))) return false;
  const typeName = String(comment.author?.__typename || "").toLowerCase();
  if (typeName === "bot") return true;
  const login = String(comment.author?.login || "").trim().toLowerCase();
  if (!login) return false;
  if (login.endsWith("[bot]") || login.endsWith("-bot")) return true;
  return KNOWN_BOT_LOGINS.has(login);
}

export function hasScreenshotEvidence(text: string): boolean {
  const src = String(text || "");
  for (const m of src.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (!NON_SCREENSHOT_IMG_URL_RE.test(m[1])) return true;
  }
  for (const m of src.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const url = m[1] || m[2] || m[3] || "";
    if (url && !NON_SCREENSHOT_IMG_URL_RE.test(url)) return true;
  }
  return false;
}

const GRAPHQL_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $filesCursor: String, $threadsCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      title
      url
      state
      isDraft
      mergeable
      reviewDecision
      body
      comments(last: 20) {
        nodes {
          body
          author {
            __typename
            login
          }
        }
      }
      reviews(last: 20) {
        nodes {
          state
          body
          author { login }
        }
      }
      files(first: 100, after: $filesCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { path }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100) {
                pageInfo { hasNextPage }
                nodes {
                  ... on CheckRun { name conclusion status }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
      reviewThreads(first: 100, after: $threadsCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          comments(first: 10) {
            totalCount
            nodes {
              databaseId
              author { login }
              body
            }
          }
          lastComment: comments(last: 1) {
            nodes {
              databaseId
              author { login }
            }
          }
        }
      }
    }
  }
}
`;

const REPLY_THREAD_MUTATION = `
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment {
      id
      url
    }
  }
}
`;

const RESOLVE_THREAD_MUTATION = `
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
    }
  }
}
`;

const GH_MAX_BUFFER = 10 * 1024 * 1024;

export interface PrTarget {
  owner: string;
  name: string;
  prNumber: number;
  hostname?: string;
}

export interface CiFailure {
  name: string;
  state: string;
}

export interface UnresolvedReviewThread {
  threadId?: string;
  path: string;
  line: number | null;
  isOutdated: boolean;
  commentCount: number;
  author: string;
  lastAuthor: string;
  excerpt: string;
}

export interface PrGateWarning {
  branch: string;
  code: string;
  message: string;
}

export interface GraphqlReviewComment {
  databaseId?: number | null;
  author?: { login?: string | null } | null;
  body?: string | null;
}

export interface GraphqlReviewThread {
  id?: string;
  isResolved?: boolean;
  isOutdated?: boolean;
  path?: string | null;
  line?: number | null;
  comments?: { totalCount?: number; nodes?: GraphqlReviewComment[] };
  lastComment?: { nodes?: GraphqlReviewComment[] };
}

export interface GraphqlCheckContext {
  name?: string;
  conclusion?: string | null;
  status?: string | null;
  context?: string;
  state?: string | null;
}

export interface GraphqlPageInfo {
  hasNextPage?: boolean;
  endCursor?: string | null;
}

export interface ChangeRequestReview {
  author: string;
  excerpt: string;
}

export interface GraphqlPrComment {
  body?: string | null;
  author?: { __typename?: string | null; login?: string | null } | null;
}

export interface GraphqlPrPayload {
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  mergeable?: string;
  reviewDecision?: string | null;
  body?: string | null;
  comments?: { nodes?: GraphqlPrComment[] };
  reviews?: { nodes?: Array<{ state?: string | null; body?: string | null; author?: { login?: string | null } | null }> };
  files?: { pageInfo?: GraphqlPageInfo; nodes?: Array<{ path?: string }> };
  commits?: {
    nodes?: Array<{
      commit?: {
        statusCheckRollup?: {
          contexts?: { pageInfo?: GraphqlPageInfo; nodes?: GraphqlCheckContext[] };
        } | null;
      };
    }>;
  };
  reviewThreads?: { pageInfo?: GraphqlPageInfo; nodes?: GraphqlReviewThread[] };
  truncated?: { files?: boolean; reviewThreads?: boolean; checks?: boolean };
}

export interface PrGateReport {
  number: number | undefined;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  mergeable: string;
  reviewDecision: string;
  filesCount: number;
  isFrontend: boolean;
  nonVisualExempt: boolean;
  hasAc: boolean;
  hasImage: boolean;
  conflictTriggered: boolean;
  ciFailures: CiFailure[];
  ciPending: CiFailure[];
  unresolvedThreads: UnresolvedReviewThread[];
  resolvedThreadsCount: number;
  changeRequestReviews: ChangeRequestReview[];
  truncated: { files: boolean; reviewThreads: boolean; checks: boolean };
  warnings: PrGateWarning[];
  gatePassed: boolean;
}

export function parseRepo(repo: string): { owner: string; name: string } {
  const parts = String(repo || "").trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repo '${repo}'. Expected '<owner>/<name>'.`);
  }
  return { owner: parts[0], name: parts[1] };
}

export function parsePrTarget(repoOrUrl: string | undefined, maybePrNumber?: string | number): PrTarget {
  const first = String(repoOrUrl || "").trim();
  const urlMatch = first.match(/^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
  if (urlMatch) {
    const host = urlMatch[1].toLowerCase();
    const result: PrTarget = { owner: urlMatch[2], name: urlMatch[3], prNumber: Number(urlMatch[4]) };
    if (host !== "github.com") result.hostname = host;
    return result;
  }
  const hashMatch = first.match(/^([^/\s#]+)\/([^/\s#]+)#(\d+)$/);
  if (hashMatch) {
    return { owner: hashMatch[1], name: hashMatch[2], prNumber: Number(hashMatch[3]) };
  }
  const { owner, name } = parseRepo(first);
  const prNumber = Number(maybePrNumber);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR number '${maybePrNumber}'. Pass '<owner>/<repo> <number>', '<owner>/<repo>#<number>', or a GitHub PR URL.`);
  }
  return { owner, name, prNumber };
}

export function extractCiStatuses(prData: GraphqlPrPayload): { failures: CiFailure[]; pending: CiFailure[] } {
  const failures: CiFailure[] = [];
  const pending: CiFailure[] = [];
  const commits = prData?.commits?.nodes || [];
  if (!commits.length) return { failures, pending };
  const contexts = commits[commits.length - 1]?.commit?.statusCheckRollup?.contexts?.nodes || [];
  for (const ctx of contexts) {
    if (!ctx || typeof ctx !== "object") continue;
    if ("conclusion" in ctx || "status" in ctx) {
      const concl = String(ctx.conclusion || "").toUpperCase();
      const status = String(ctx.status || "").toUpperCase();
      if (["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED", "STARTUP_FAILURE", "STALE"].includes(concl)) {
        failures.push({ name: ctx.name || "unknown", state: concl });
      } else if (!concl && ["IN_PROGRESS", "QUEUED", "WAITING", "PENDING", "REQUESTED"].includes(status)) {
        pending.push({ name: ctx.name || "unknown", state: status });
      }
    } else if ("state" in ctx) {
      const st = String(ctx.state || "").toUpperCase();
      if (["FAILURE", "ERROR"].includes(st)) {
        failures.push({ name: ctx.context || "unknown", state: st });
      } else if (st === "PENDING") {
        pending.push({ name: ctx.context || "unknown", state: st });
      }
    }
  }
  return { failures, pending };
}

export function extractCiFailures(prData: GraphqlPrPayload): CiFailure[] {
  return extractCiStatuses(prData).failures;
}

export function extractReviewThreads(prData: Pick<GraphqlPrPayload, "reviewThreads">): {
  unresolved: UnresolvedReviewThread[];
  resolvedCount: number;
} {
  const threads = prData?.reviewThreads?.nodes || [];
  const unresolved: UnresolvedReviewThread[] = [];
  let resolvedCount = 0;
  for (const th of threads) {
    if (!th || typeof th !== "object") continue;
    if (th.isResolved) {
      resolvedCount += 1;
      continue;
    }
    const comments = th.comments?.nodes || [];
    const first = comments[0] || {};
    const lastFromAlias = th.lastComment?.nodes?.[0];
    const last = lastFromAlias || comments[comments.length - 1] || {};
    const item: UnresolvedReviewThread = {
      path: th.path || "<general>",
      line: th.line ?? null,
      isOutdated: Boolean(th.isOutdated),
      commentCount: th.comments?.totalCount ?? comments.length,
      author: first.author?.login || "unknown",
      lastAuthor: last.author?.login || "unknown",
      excerpt: String(first.body || "").trim().replace(/\s+/g, " ").slice(0, 140),
    };
    if (th.id) item.threadId = th.id;
    unresolved.push(item);
  }
  return { unresolved, resolvedCount };
}

export function evaluatePrGates(prData: GraphqlPrPayload): PrGateReport {
  const state = String(prData?.state || "UNKNOWN").toUpperCase();
  const isDraft = Boolean(prData?.isDraft);
  const mergeable = String(prData?.mergeable || "UNKNOWN").toUpperCase();
  const reviewDecision = String(prData?.reviewDecision || "NONE").toUpperCase();
  const body = String(prData?.body || "");
  const commentBodies = (prData?.comments?.nodes || [])
    .filter((c) => !isBotComment(c))
    .map((c) => String(c?.body || ""))
    .filter(Boolean);
  const combinedEvidenceText = [body, ...commentBodies].join("\n\n");
  const files = (prData?.files?.nodes || []).map((n) => n?.path || "").filter(Boolean);

  const isFrontend = files.some((p) => FE_FILE_RE.test(p));
  const nonVisualExempt = NON_VISUAL_RE.test(combinedEvidenceText);
  const hasImage = hasScreenshotEvidence(combinedEvidenceText);
  const hasAc = AC_RE.test(combinedEvidenceText);
  const conflictTriggered = state === "OPEN" && mergeable === "CONFLICTING";

  const { failures: ciFailures, pending: ciPending } = extractCiStatuses(prData);
  const { unresolved: unresolvedThreads, resolvedCount } = extractReviewThreads(prData);
  const latestReviewByAuthor = new Map<string, { state: string; body: string }>();
  for (const r of prData?.reviews?.nodes || []) {
    const author = r?.author?.login || "unknown";
    const rState = String(r?.state || "").toUpperCase();
    const rBody = String(r?.body || "").trim();
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(rState)) {
      latestReviewByAuthor.set(author, { state: rState, body: rBody });
    }
  }
  const changeRequestReviews: ChangeRequestReview[] = [...latestReviewByAuthor.entries()]
    .filter(([, rv]) => rv.state === "CHANGES_REQUESTED" && Boolean(rv.body))
    .map(([author, rv]) => ({
      author,
      excerpt: rv.body.replace(/\s+/g, " ").slice(0, 180),
    }));

  const warnings: PrGateWarning[] = [];
  if (conflictTriggered) {
    warnings.push({
      branch: "Branch 2",
      code: "MERGE_CONFLICT",
      message: "PR is OPEN and has merge conflicts with base branch.",
    });
  }
  if (!hasAc) {
    warnings.push({
      branch: "Branch 1",
      code: "MISSING_AC",
      message: "No explicit AC-x / Acceptance Criteria section detected in PR body.",
    });
  }
  if (isFrontend && !nonVisualExempt && !hasImage) {
    warnings.push({
      branch: "Branch 4",
      code: "MISSING_FE_SCREENSHOT",
      message: "Frontend UI files changed without screenshot evidence (and no 'Visual Impact: None' exemption).",
    });
  }
  if (ciFailures.length > 0) {
    warnings.push({
      branch: "Branch 3",
      code: "CI_FAILED",
      message: `Failing CI check(s): ${ciFailures.map((f) => f.name).join(", ")}`,
    });
  }
  if (ciPending.length > 0) {
    warnings.push({
      branch: "Branch 3",
      code: "CI_PENDING",
      message: `In-progress/pending CI check(s): ${ciPending.map((f) => `${f.name} (${f.state})`).join(", ")}`,
    });
  }
  if (unresolvedThreads.length > 0) {
    warnings.push({
      branch: "Checkpoint 1",
      code: "UNRESOLVED_THREADS",
      message: `${unresolvedThreads.length} unresolved inline review thread(s) require FIX/REFUTE triage.`,
    });
  }
  if (reviewDecision === "CHANGES_REQUESTED") {
    warnings.push({
      branch: "Checkpoint 1",
      code: "CHANGES_REQUESTED",
      message: "PR has a CHANGES_REQUESTED review decision (check top-level review comments).",
    });
  }
  const commits = prData?.commits?.nodes || [];
  const checksHasNext = Boolean(
    commits[commits.length - 1]?.commit?.statusCheckRollup?.contexts?.pageInfo?.hasNextPage
  );
  const truncated = {
    files: Boolean(prData?.truncated?.files),
    reviewThreads: Boolean(prData?.truncated?.reviewThreads),
    checks: Boolean(prData?.truncated?.checks || checksHasNext),
  };
  if (truncated.files || truncated.reviewThreads || truncated.checks) {
    const parts: string[] = [];
    if (truncated.files) parts.push("files");
    if (truncated.reviewThreads) parts.push("reviewThreads");
    if (truncated.checks) parts.push("checks");
    warnings.push({
      branch: "Checkpoint 1",
      code: "DATA_TRUNCATED",
      message: `PR GraphQL pagination hit safety cap (${parts.join(", ")} truncated); verify remaining pages manually.`,
    });
  }

  return {
    number: prData?.number,
    title: prData?.title || "",
    url: prData?.url || "",
    state,
    isDraft,
    mergeable,
    reviewDecision,
    filesCount: files.length,
    isFrontend,
    nonVisualExempt,
    hasAc,
    hasImage,
    conflictTriggered,
    ciFailures,
    ciPending,
    unresolvedThreads,
    resolvedThreadsCount: resolvedCount,
    changeRequestReviews,
    truncated,
    warnings,
    gatePassed: warnings.length === 0,
  };
}

function runGhGraphql<T>(args: string[], hostname?: string): T {
  const fullArgs = ["api", "graphql"];
  if (hostname && hostname !== "github.com") {
    fullArgs.push("--hostname", hostname);
  }
  fullArgs.push(...args);
  const stdout = execFileSync("gh", fullArgs, {
    encoding: "utf-8",
    maxBuffer: GH_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const payload = JSON.parse(stdout) as { errors?: unknown[]; data?: T };
  if (payload.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(payload.errors)}`);
  }
  return payload.data as T;
}

export function fetchPrGraphql(owner: string, name: string, prNumber: number, hostname?: string): GraphqlPrPayload {
  const maxPages = 5;
  let filesCursor: string | null = null;
  let threadsCursor: string | null = null;
  let merged: GraphqlPrPayload | null = null;
  const allFiles: Array<{ path?: string }> = [];
  const allThreads: GraphqlReviewThread[] = [];
  let filesHasMore = true;
  let threadsHasMore = true;

  for (let page = 0; page < maxPages && (filesHasMore || threadsHasMore); page++) {
    const vars = ["-f", `query=${GRAPHQL_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${prNumber}`];
    if (filesCursor) vars.push("-f", `filesCursor=${filesCursor}`);
    if (threadsCursor) vars.push("-f", `threadsCursor=${threadsCursor}`);

    const data = runGhGraphql<{ repository?: { pullRequest?: GraphqlPrPayload | null } }>(vars, hostname);
    const pr = data?.repository?.pullRequest;
    if (!pr) {
      throw new Error(`PR #${prNumber} not found in ${owner}/${name}`);
    }
    if (!merged) merged = { ...pr };

    if (filesHasMore) {
      allFiles.push(...(pr.files?.nodes || []));
      filesHasMore = Boolean(pr.files?.pageInfo?.hasNextPage);
      filesCursor = pr.files?.pageInfo?.endCursor || null;
      if (!filesCursor) filesHasMore = false;
    }
    if (threadsHasMore) {
      allThreads.push(...(pr.reviewThreads?.nodes || []));
      threadsHasMore = Boolean(pr.reviewThreads?.pageInfo?.hasNextPage);
      threadsCursor = pr.reviewThreads?.pageInfo?.endCursor || null;
      if (!threadsCursor) threadsHasMore = false;
    }
  }

  const commits = merged?.commits?.nodes || [];
  const checksHasMore = Boolean(
    commits[commits.length - 1]?.commit?.statusCheckRollup?.contexts?.pageInfo?.hasNextPage
  );

  return {
    ...(merged || {}),
    files: { nodes: allFiles },
    reviewThreads: { nodes: allThreads },
    truncated: { files: filesHasMore, reviewThreads: threadsHasMore, checks: checksHasMore },
  };
}

export function resolveReviewThread({
  threadId,
  hostname,
}: {
  threadId: string;
  hostname?: string;
}): { id: string; isResolved: boolean } {
  const cleanThreadId = String(threadId || "").trim();
  if (!cleanThreadId) throw new Error("--thread-id is required to resolve a review thread.");
  const data = runGhGraphql<{ resolveReviewThread?: { thread?: { id?: string; isResolved?: boolean } } }>(
    ["-f", `query=${RESOLVE_THREAD_MUTATION}`, "-f", `threadId=${cleanThreadId}`],
    hostname
  );
  const thread = data?.resolveReviewThread?.thread;
  if (!thread?.id) {
    throw new Error(`Failed to resolve review thread '${cleanThreadId}'.`);
  }
  return { id: thread.id, isResolved: Boolean(thread.isResolved) };
}

export function replyToReviewThread({
  threadId,
  body,
  hostname,
  resolve = false,
}: {
  threadId: string;
  body: string;
  hostname?: string;
  resolve?: boolean;
}): { id: string; url: string; resolved?: boolean } {
  const cleanThreadId = String(threadId || "").trim();
  const cleanBody = String(body || "").trim();
  if (!cleanThreadId) throw new Error("--thread-id is required to reply to a review thread.");
  if (!cleanBody) throw new Error("--body must be a non-empty reply string.");

  const data = runGhGraphql<{ addPullRequestReviewThreadReply?: { comment?: { id?: string; url?: string } } }>(
    ["-f", `query=${REPLY_THREAD_MUTATION}`, "-f", `threadId=${cleanThreadId}`, "-f", `body=${cleanBody}`],
    hostname
  );
  const comment = data?.addPullRequestReviewThreadReply?.comment;
  if (!comment?.id) {
    throw new Error(`Failed to post reply to review thread '${cleanThreadId}'.`);
  }
  if (resolve) {
    const resolved = resolveReviewThread({ threadId: cleanThreadId, hostname });
    return { id: comment.id, url: comment.url || "", resolved: resolved.isResolved };
  }
  return { id: comment.id, url: comment.url || "" };
}

export function formatPrReport(report: PrGateReport): string {
  const lines = [
    `PR #${report.number}: ${report.title}`,
    `  State: ${report.state}${report.isDraft ? " (DRAFT)" : ""} | Mergeable: ${report.mergeable} | Review: ${report.reviewDecision} | Conflict Branch: ${report.conflictTriggered}`,
    `  Files: ${report.filesCount} | Frontend: ${report.isFrontend} (Non-Visual Exempt: ${report.nonVisualExempt})`,
    `  AC Section: ${report.hasAc} | Screenshot: ${report.hasImage} | CI Failures: ${report.ciFailures.length} | CI Pending: ${report.ciPending.length}`,
    `  Review Threads: ${report.unresolvedThreads.length} unresolved / ${report.resolvedThreadsCount} resolved`,
  ];
  report.unresolvedThreads.forEach((th, idx) => {
    const loc = th.line ? `${th.path}:${th.line}` : th.path;
    const outdated = th.isOutdated ? " [outdated]" : "";
    const idTag = th.threadId ? ` [id=${th.threadId}]` : "";
    lines.push(`    Thread #${idx + 1} (${th.author} -> last:${th.lastAuthor}) @ ${loc}${outdated}${idTag}: ${th.excerpt}`);
  });
  report.changeRequestReviews.forEach((rv, idx) => {
    lines.push(`    Review #${idx + 1} [CHANGES_REQUESTED] (${rv.author}): ${rv.excerpt}`);
  });
  for (const w of report.warnings) {
    lines.push(`  [GATE ${w.code} - ${w.branch}] ${w.message}`);
  }
  if (report.gatePassed) {
    lines.push("  [PASS] All Step 1 intake & evidence gates satisfied.");
  }
  return lines.join("\n");
}
