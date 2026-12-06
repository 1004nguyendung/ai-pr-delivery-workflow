/**
 * CLI handler for `pr-delivery auth-save` (interactive & non-TTY authenticated session capture).
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { expandHomePath, writeFileAtomicSync } from "../utils/fs-utils.js";
import { launchBrowser } from "../visual/artifacts.js";
import { hasAuthStateProgressed, type AuthStorageStateSnapshot } from "../visual/storage-state.js";
import type { CliFlags } from "./types.js";

export async function cmdAuthSave(flags: CliFlags): Promise<void> {
  if (!flags.url || !flags.out) throw new Error("Usage: pr-delivery auth-save --url <login-url> --out <site.auth.json>");
  const absOut = path.resolve(expandHomePath(flags.out));
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  const saveState = async (): Promise<void> => {
    const state = await context.storageState();
    writeFileAtomicSync(absOut, JSON.stringify(state, null, 2) + "\n", 0o600);
  };

  try {
    console.log(`[PHASE] Opening login browser at ${flags.url}`);
    await page.goto(flags.url, { waitUntil: "domcontentloaded" });
    if (process.stdin.isTTY) {
      console.log("[AUTH] Complete login manually, then press ENTER here to save storageState...");
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await new Promise<void>((resolve) =>
        rl.question("", () => {
          rl.close();
          resolve();
        })
      );
      await saveState();
    } else {
      await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
      const baselineUrl = page.url();
      const baselineState = await context.storageState().catch(() => ({ cookies: [], origins: [] }));

      console.log("[PHASE] Complete login in the browser window, then close the browser window to finish saving.");
      let polling = false;
      let latestValidState: AuthStorageStateSnapshot | null = null;
      const pollState = async (): Promise<void> => {
        if (polling || page.isClosed()) return;
        polling = true;
        try {
          const currentUrl = page.url();
          const current = await context.storageState();
          if (
            hasAuthStateProgressed({
              baseline: baselineState,
              current,
              baselineUrl,
              currentUrl,
            })
          ) {
            latestValidState = current;
          }
        } catch {
          // page may be navigating or closing
        } finally {
          polling = false;
        }
      };
      page.on("load", () => void pollState());
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) void pollState();
      });
      const interval = setInterval(() => void pollState(), 350);
      try {
        await new Promise<void>((resolve) => {
          page.once("close", () => resolve());
          browser.once("disconnected", () => resolve());
        });
      } finally {
        clearInterval(interval);
      }
      if (!latestValidState) {
        const preservedNote = fs.existsSync(absOut) ? ` Existing file at ${absOut} was left untouched.` : "";
        throw new Error(
          `[AUTH] Browser closed before login completed (no authenticated session change detected).${preservedNote}`
        );
      }
      writeFileAtomicSync(absOut, JSON.stringify(latestValidState, null, 2) + "\n", 0o600);
    }
    console.log(`[PASS] Saved authenticated session -> ${absOut} (mode 0600, gitignored)`);
  } finally {
    try {
      await browser.close();
    } catch {
      // already disconnected
    }
  }
}
