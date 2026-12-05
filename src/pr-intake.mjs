/**
 * Step 1 PR Intake, GraphQL Review Thread Triage & Hard Gate Evaluator.
 * Pure Node.js ESM (uses `gh api graphql`, zero Python/Bash wrappers).
 */

import { execFileSync } from "node:child_process";

const FE_FILE_RE = /\.(tsx|jsx|css|scss|sass|less|vue|svelte|html)$/i;
const IMAGE_RE = /!\[[^\]]*\]\([^)]+\)|<img\b/i;
const AC_RE = /\bAC[-_ ]?\d+|Acceptance Criteria/i;
const NON_VISUAL_RE = /Visual\s+Impact\s*:\s*None\b/i;

const GRAPHQL_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      title
      url
      state
      mergeable
      body
      files(first: 100) {
        nodes { path }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 50) {
                nodes {
                  ... on CheckRun { name conclusion status }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          comments(first: 10) {
            nodes {
              author { login }
              body
            }
          }
        }
      }
    }
  }
}
`;

export function parsePrTarget(repoOrUrl, maybePrNumber) {
  const first = String(repoOrUrl || "").trim();
  const urlMatch = first.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
  if (urlMatch) {
    return { owner: urlMatch[1], name: urlMatch[2], prNumber: Number(urlMatch[3]) };
  }
  const { owner, name } = parseRepo(first);
  const prNumber = Number(maybePrNumber);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR number '${maybePrNumber}'. Pass '<owner>/<repo> <number>' or a GitHub PR URL.`);
  }
  return { owner, name, prNumber };
}

export function parseRepo(repo) {
  const parts = String(repo || "").trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repo '${repo}'. Expected '<owner>/<name>'.`);
  }
  return { owner: parts[0], name: parts[1] };
}

export function extractCiFailures(prData) {
  const failures = [];
  const commits = prData?.commits?.nodes || [];
  if (!commits.length) return failures;
  const contexts = commits[commits.length - 1]?.commit?.statusCheckRollup?.contexts?.nodes || [];
  for (const ctx of contexts) {
    if (!ctx || typeof ctx !== "object") continue;
    if ("conclusion" in ctx) {
      const concl = String(ctx.conclusion || "").toUpperCase();
      if (["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED"].includes(concl)) {
        failures.push({ name: ctx.name || "unknown", state: concl });
      }
    } else if ("state" in ctx) {
      const st = String(ctx.state || "").toUpperCase();
      if (["FAILURE", "ERROR"].includes(st)) {
        failures.push({ name: ctx.context || "unknown", state: st });
      }
    }
  }
  return failures;
}

export function extractReviewThreads(prData) {
  const threads = prData?.reviewThreads?.nodes || [];
  const unresolved = [];
  let resolvedCount = 0;
  for (const th of threads) {
    if (!th || typeof th !== "object") continue;
    if (th.isResolved) {
      resolvedCount += 1;
      continue;
    }
    const comments = th.comments?.nodes || [];
    const first = comments[0] || {};
    const last = comments[comments.length - 1] || {};
    unresolved.push({
      path: th.path || "<general>",
      line: th.line ?? null,
      isOutdated: Boolean(th.isOutdated),
      commentCount: comments.length,
      author: first.author?.login || "unknown",
      lastAuthor: last.author?.login || "unknown",
      excerpt: String(first.body || "").trim().replace(/\s+/g, " ").slice(0, 140),
    });
  }
  return { unresolved, resolvedCount };
}

export function evaluatePrGates(prData) {
  const state = String(prData?.state || "UNKNOWN").toUpperCase();
  const mergeable = String(prData?.mergeable || "UNKNOWN").toUpperCase();
  const body = String(prData?.body || "");
  const files = (prData?.files?.nodes || []).map((n) => n?.path || "").filter(Boolean);

  const isFrontend = files.some((p) => FE_FILE_RE.test(p));
  const nonVisualExempt = NON_VISUAL_RE.test(body);
  const hasImage = IMAGE_RE.test(body);
  const hasAc = AC_RE.test(body);
  const conflictTriggered = state === "OPEN" && mergeable === "CONFLICTING";

  const ciFailures = extractCiFailures(prData);
  const { unresolved: unresolvedThreads, resolvedCount } = extractReviewThreads(prData);

  const warnings = [];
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
  if (unresolvedThreads.length > 0) {
    warnings.push({
      branch: "Checkpoint 1",
      code: "UNRESOLVED_THREADS",
      message: `${unresolvedThreads.length} unresolved inline review thread(s) require FIX/REFUTE triage.`,
    });
  }

  return {
    number: prData?.number,
    title: prData?.title || "",
    url: prData?.url || "",
    state,
    mergeable,
    filesCount: files.length,
    isFrontend,
    nonVisualExempt,
    hasAc,
    hasImage,
    conflictTriggered,
    ciFailures,
    unresolvedThreads,
    resolvedThreadsCount: resolvedCount,
    warnings,
    gatePassed: warnings.length === 0,
  };
}

export function fetchPrGraphql(owner, name, prNumber) {
  const stdout = execFileSync(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${GRAPHQL_QUERY}`,
      "-F",
      `owner=${owner}`,
      "-F",
      `name=${name}`,
      "-F",
      `number=${prNumber}`,
    ],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }
  );
  const payload = JSON.parse(stdout);
  if (payload.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(payload.errors)}`);
  }
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr) {
    throw new Error(`PR #${prNumber} not found in ${owner}/${name}`);
  }
  return pr;
}

export function formatPrReport(report) {
  const lines = [
    `PR #${report.number}: ${report.title}`,
    `  State: ${report.state} | Mergeable: ${report.mergeable} | Conflict Branch: ${report.conflictTriggered}`,
    `  Files: ${report.filesCount} | Frontend: ${report.isFrontend} (Non-Visual Exempt: ${report.nonVisualExempt})`,
    `  AC Section: ${report.hasAc} | Screenshot: ${report.hasImage} | CI Failures: ${report.ciFailures.length}`,
    `  Review Threads: ${report.unresolvedThreads.length} unresolved / ${report.resolvedThreadsCount} resolved`,
  ];
  report.unresolvedThreads.forEach((th, idx) => {
    const loc = th.line ? `${th.path}:${th.line}` : th.path;
    const outdated = th.isOutdated ? " [outdated]" : "";
    lines.push(`    Thread #${idx + 1} (${th.author} -> last:${th.lastAuthor}) @ ${loc}${outdated}: ${th.excerpt}`);
  });
  for (const w of report.warnings) {
    lines.push(`  [GATE ${w.code} - ${w.branch}] ${w.message}`);
  }
  if (report.gatePassed) {
    lines.push("  [PASS] All Step 1 intake & evidence gates satisfied.");
  }
  return lines.join("\n");
}
