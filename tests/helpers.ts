import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GraphqlCheckContext, GraphqlPrPayload, GraphqlReviewThread } from "../src/pr-intake.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled location is dist/tests/helpers.js -> 2 levels up is repository root
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const CLI = path.join(REPO_ROOT, "bin", "pr-delivery.mjs");
export const SAMPLE_SPEC = path.join(REPO_ROOT, "examples", "sample-change.spec.md");
export const INSTALL_SH = path.join(REPO_ROOT, "install.sh");
export const INSTALL_PS1 = path.join(REPO_ROOT, "install.ps1");

export function makePr({
  state = "OPEN",
  mergeable = "MERGEABLE",
  body = "## Acceptance Criteria\n- AC-1: Works\n![AC-1](https://example.com/a.png)",
  files = ["src/App.tsx"],
  threads = [],
  checks = [],
}: {
  state?: string;
  mergeable?: string;
  body?: string;
  files?: string[];
  threads?: GraphqlReviewThread[];
  checks?: GraphqlCheckContext[];
} = {}): GraphqlPrPayload {
  return {
    number: 42,
    title: "feat: sample PR",
    url: "https://github.com/org/repo/pull/42",
    state,
    mergeable,
    body,
    files: { nodes: files.map((p) => ({ path: p })) },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
    reviewThreads: { nodes: threads },
  };
}
