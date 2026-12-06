#!/usr/bin/env node
/**
 * Thin executable entrypoint for compiled TypeScript CLI (`dist/src/cli.js`).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const compiledCli = path.resolve(__dirname, "..", "dist", "src", "cli.js");

if (!fs.existsSync(compiledCli)) {
  console.error("[ALERT] Compiled CLI not found at dist/src/cli.js. Run 'yarn install && yarn build' first.");
  process.exit(1);
}

const { runCli } = await import(pathToFileURL(compiledCli).href);
runCli().catch((err) => {
  console.error(`[ALERT] ${err?.message || err}`);
  process.exit(1);
});
