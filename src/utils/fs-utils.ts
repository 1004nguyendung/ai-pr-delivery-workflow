/**
 * Shared filesystem utilities (home path expansion, canonical realpath, atomic 0600 writes).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function expandHomePath(raw: string | undefined): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

export function canonicalPathSafe(p: string | undefined): string {
  if (!p) return "";
  const abs = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === "function" ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

export function writeFileAtomicSync(targetPath: string, content: string, mode = 0o600): void {
  const absTarget = path.resolve(targetPath);
  const dir = path.dirname(absTarget);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(absTarget)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf-8", mode });
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // best-effort on Windows
    }
    fs.renameSync(tmpPath, absTarget);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}
