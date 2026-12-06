/**
 * Safe Visual Evidence Run Discovery & Path Traversal Guard.
 */

import fs from "node:fs";
import path from "node:path";

const NON_EVIDENCE_DIR_RE = /^ticket-.*-attachments$/i;

export function listEvidenceRuns(evidenceRoot: string) {
  if (!fs.existsSync(evidenceRoot)) return [];
  const topDirs = fs
    .readdirSync(evidenceRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !NON_EVIDENCE_DIR_RE.test(d.name))
    .map((d) => {
      const dir = path.join(evidenceRoot, d.name);
      try {
        return {
          runId: d.name,
          dir,
          updatedAt: fs.statSync(dir).mtime.toISOString(),
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is { runId: string; dir: string; updatedAt: string } => x !== null)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 30);

  return topDirs
    .map(({ runId, dir, updatedAt }) => {
      try {
        const files = fs.readdirSync(dir).filter((f) => !f.startsWith("."));
        const readOpt = (f: string) =>
          fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf-8") : "";
        let networkProof: unknown = null;
        const npRaw = readOpt("network-proof.json");
        if (npRaw) {
          try {
            networkProof = JSON.parse(npRaw);
          } catch {
            networkProof = null;
          }
        }
        let meta: unknown = null;
        const metaRaw = readOpt("evidence-meta.json");
        if (metaRaw) {
          try {
            meta = JSON.parse(metaRaw);
          } catch {
            meta = null;
          }
        }
        const metaObj = meta as { videoFile?: string } | null;
        const video = files.includes("demo.mp4")
          ? "demo.mp4"
          : files.includes("demo.webm")
            ? "demo.webm"
            : metaObj?.videoFile && files.includes(metaObj.videoFile)
              ? metaObj.videoFile
              : null;
        return {
          runId,
          updatedAt,
          video,
          screenshots: files.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f)).sort(),
          meta,
          networkProof,
          evidenceTableMd: readOpt("evidence-table.md"),
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export function resolveSafeEvidenceDir(evidenceRoot: string, runId: string | null): string | null {
  if (!runId) return null;
  if (runId.includes("..") || runId.includes("/") || runId.includes("\\")) return null;
  const rootAbs = path.resolve(evidenceRoot);
  const candidate = path.resolve(rootAbs, runId);
  if (!candidate.startsWith(rootAbs + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) return null;
  return candidate;
}

export function resolveSafeEvidenceFile(
  evidenceRoot: string,
  runId: string | null,
  fileName: string | null
): string | null {
  if (!runId || !fileName) return null;
  if ([runId, fileName].some((s) => s.includes("..") || s.includes("/") || s.includes("\\"))) return null;
  const rootAbs = path.resolve(evidenceRoot);
  const candidate = path.resolve(rootAbs, runId, fileName);
  if (!candidate.startsWith(rootAbs + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  return candidate;
}
