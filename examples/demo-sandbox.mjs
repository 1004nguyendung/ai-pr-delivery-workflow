#!/usr/bin/env node
/**
 * Isolated Full-Stack Local Self-Test Harness (kept completely outside production CLI).
 *
 * Starts TWO real localhost HTTP servers (Backend API + Frontend App), runs VisualVerifyDriver
 * in `fullstack-local` mode, verifies live API origin integrity, and produces real video +
 * DOM-boxed AC screenshots + network-proof.json + evidence-table.md.
 *
 * Usage:
 *   node examples/demo-sandbox.mjs [--out-dir <dir>] [--headed]
 */

import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EnvOrchestrator } from "../dist/src/env-orchestrator.js";
import { launchBrowser, VisualVerifyDriver } from "../dist/src/visual-driver.js";

function parseOutDir(argv) {
  const idx = argv.indexOf("--out-dir");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  return path.join(os.tmpdir(), "pr-delivery-evidence", "demo-fullstack-local");
}

function buildFrontendHtml(beOrigin) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Quick Add Blocklist — Full-Stack Local Demo</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #f8fafc; padding: 36px 48px; }
    .card { max-width: 820px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    h1 { margin: 0 0 6px; font-size: 22px; }
    .sub { color: #94a3b8; font-size: 13px; margin-bottom: 22px; }
    .row { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; }
    input { flex: 1; background: #0f172a; border: 1.5px solid #475569; color: #f8fafc; padding: 11px 14px; border-radius: 8px; font-size: 15px; }
    button { background: #2563eb; color: #fff; border: none; padding: 11px 18px; border-radius: 8px; font-size: 14px; font-weight: 700; cursor: pointer; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; min-height: 44px; padding: 10px; background: #0f172a; border: 1px dashed #334155; border-radius: 10px; margin-bottom: 18px; }
    .chip { display: inline-flex; align-items: center; background: #1d4ed8; color: #fff; padding: 6px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #065f46; color: #a7f3d0; }
    .error { color: #fda4af; font-size: 13px; min-height: 20px; margin-bottom: 10px; }
    .footer { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #334155; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Blocklist Quick Add (Live Local FE &rarr; Local BE)</h1>
    <div class="sub">API Target: <code>${beOrigin}</code> (real HTTP fetch calls verified in network-proof.json)</div>
    <div class="row">
      <input id="site-input" placeholder="Enter Site IDs (comma-separated, e.g. 1024, 2048)" />
      <button id="add-btn" type="button">Add Sites</button>
    </div>
    <div id="error-msg" class="error"></div>
    <div id="chip-list" class="chips"></div>
    <div class="footer">
      <div>Quota: <span id="quota-badge" class="badge">0 / 50 Custom Sites</span></div>
      <button id="save-btn" type="button">Save Changes</button>
    </div>
  </div>
  <script>
    const API = ${JSON.stringify(beOrigin)};
    const input = document.getElementById("site-input");
    const err = document.getElementById("error-msg");
    const chips = document.getElementById("chip-list");
    const quota = document.getElementById("quota-badge");

    function render(data) {
      chips.innerHTML = "";
      for (const s of data.sites) {
        const el = document.createElement("span");
        el.className = "chip";
        el.textContent = "Site #" + s;
        chips.appendChild(el);
      }
      quota.textContent = (data.saved ? "Saved (" : "") + data.sites.length + " / 50 Custom Sites" + (data.saved ? ")" : "");
    }

    document.getElementById("add-btn").addEventListener("click", async () => {
      err.textContent = "";
      const res = await fetch(API + "/api/blocklists/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw: input.value })
      });
      const data = await res.json();
      if (!res.ok) { err.textContent = data.error; return; }
      input.value = "";
      render(data);
    });

    document.getElementById("save-btn").addEventListener("click", async () => {
      const res = await fetch(API + "/api/blocklists/save", { method: "POST" });
      render(await res.json());
    });
  </script>
</body>
</html>`;
}

function startServers() {
  const sites = new Set();
  const beServer = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.method === "POST" && req.url === "/api/blocklists/sites") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parts = String(JSON.parse(body || "{}").raw || "").split(",").map((s) => s.trim()).filter(Boolean);
        const invalid = parts.filter((p) => !/^\d+$/.test(p));
        if (invalid.length) {
          res.writeHead(422, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `Invalid Site ID(s) rejected: ${invalid.join(", ")}` }));
          return;
        }
        parts.forEach((p) => sites.add(p));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sites: [...sites], saved: false }));
      });
      return;
    }
    if (req.method === "POST" && req.url === "/api/blocklists/save") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sites: [...sites], saved: true }));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    beServer.listen(0, "127.0.0.1", () => {
      const beUrl = `http://127.0.0.1:${beServer.address().port}`;
      const html = buildFrontendHtml(beUrl);
      const feServer = http.createServer((_, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      });
      feServer.listen(0, "127.0.0.1", () => {
        resolve({
          feUrl: `http://127.0.0.1:${feServer.address().port}`,
          beUrl,
          close: () => {
            feServer.close();
            beServer.close();
            if (typeof feServer.closeAllConnections === "function") feServer.closeAllConnections();
            if (typeof beServer.closeAllConnections === "function") beServer.closeAllConnections();
          },
        });
      });
    });
  });
}

async function main() {
  const outDir = parseOutDir(process.argv.slice(2));
  const headed = process.argv.includes("--headed");
  const servers = await startServers();
  const orchestrator = new EnvOrchestrator({
    envMode: "fullstack-local",
    feUrl: servers.feUrl,
    beUrl: servers.beUrl,
    beHealthUrl: `${servers.beUrl}/health`,
  });

  try {
    console.log("[PHASE] Verifying local Backend & Frontend health");
    const envMeta = await orchestrator.prepare();
    console.log("[PHASE] Launching Playwright visual recorder");
    const playwright = await import("playwright-core");
    const browser = await launchBrowser(playwright, { headless: !headed });
    const viewport = { width: 1280, height: 720 };
    const context = await browser.newContext({ viewport, recordVideo: { dir: outDir, size: viewport } });
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir,
      title: "Full-Stack Local FE -> BE Quick Add Verification",
      viewport,
      envMeta,
    });

    let finalized = false;
    try {
      await driver.init();
      await page.goto(envMeta.feUrl, { waitUntil: "networkidle" });
      await driver.step("SETUP", `Truy cập trực tiếp FE local ${envMeta.feUrl} kết nối BE local ${envMeta.beUrl}`, 500);

      await driver.type(page.locator("#site-input"), "1024, 2048, 4096", "AC-1", 'Nhập Site IDs "1024, 2048, 4096" vào ô Quick Add');
      await driver.click(page.locator("#add-btn"), "AC-1", 'Bấm "Add Sites" gọi POST /api/blocklists/sites trên BE local');
      await page.waitForFunction(() => document.querySelectorAll("#chip-list .chip").length === 3);
      await driver.captureAC("AC-1", page.locator("#chip-list"), "BE local trả HTTP 200 và FE render 3 chip-token (Site #1024, #2048, #4096)");

      await driver.type(page.locator("#site-input"), "abc-bad", "AC-2", 'Nhập Site ID sai định dạng "abc-bad" để kiểm tra validation');
      await driver.click(page.locator("#add-btn"), "AC-2", 'Bấm "Add Sites" và xác nhận BE local chặn trả HTTP 422');
      await page.waitForFunction(() => (document.getElementById("error-msg")?.textContent || "").includes("abc-bad"));
      await driver.captureAC("AC-2", page.locator("#error-msg"), 'BE local trả HTTP 422 và FE hiển thị rõ "Invalid Site ID(s) rejected: abc-bad"');

      await driver.click(page.locator("#save-btn"), "AC-3", 'Bấm "Save Changes" gọi POST /api/blocklists/save');
      await page.waitForFunction(() => (document.getElementById("quota-badge")?.textContent || "").includes("Saved (3 / 50"));
      await driver.captureAC("AC-3", page.locator("#quota-badge"), 'POST /api/blocklists/save trả 200 OK — badge cập nhật "Saved (3 / 50 Custom Sites)"');

      await driver.step("DONE", "Hoàn tất verify 3/3 AC + xác thực network origin", 600);
      finalized = true;
      const result = await driver.finalize(context, { requireApiCalls: true });
      console.log("[PASS] Full-stack local visual verification completed!");
      console.log("  Video:", result.videoPath);
      console.log("  Network Proof:", result.networkProofPath, `(${result.networkAudit.totalApiCalls} API calls)`);
      console.log("  Evidence Table:", result.tablePath);
    } catch (err) {
      if (!finalized) await driver.flushOnError(context);
      throw err;
    } finally {
      await browser.close();
    }
  } finally {
    await orchestrator.teardown();
    servers.close();
  }
}

main().catch((err) => {
  console.error(`[ALERT] ${err.message}`);
  process.exit(1);
});
