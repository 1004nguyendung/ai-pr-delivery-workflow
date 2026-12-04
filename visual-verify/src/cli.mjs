#!/usr/bin/env node
/**
 * CLI for Real-Environment Playwright Visual Verification & OpenSpec Scaffolding.
 *
 * Commands:
 *   1. Scaffold verification script from OpenSpec delta spec:
 *      node src/cli.mjs scaffold <spec.md> --out <verify-script.mjs>
 *
 *   2. Save authenticated browser session once for auth-gated domains:
 *      node src/cli.mjs auth-save --url https://dev.example.com/login --out /tmp/dev.auth.json
 *
 *   3. Run visual verification against REAL environment (3 strict modes):
 *      - Deployed domain:
 *        node src/cli.mjs run verify.mjs --env-mode deployed --url https://staging.example.com --storage-state /tmp/dev.auth.json --out-dir ./evidence/pr-1
 *      - FE local + BE deployed dev server:
 *        node src/cli.mjs run verify.mjs --env-mode fe-local-be-dev --fe-url http://localhost:5173 --be-url https://dev-api.example.com --fe-cmd "npm run dev -- --port 5173" --fe-cwd /path/to/fe --out-dir ./evidence/pr-2
 *      - Full-stack parallel local (FE local + BE local — mandatory for FE+BE tasks/epics/bugs):
 *        node src/cli.mjs run verify.mjs --env-mode fullstack-local --fe-url http://localhost:5173 --be-url http://localhost:8080 --be-cmd "./gradlew bootRun" --be-cwd /path/to/be --fe-cmd "npm run dev -- --port 5173" --fe-cwd /path/to/fe --out-dir ./evidence/pr-3
 *
 *   4. Self-test fullstack-local demo (spins up REAL local HTTP Backend + REAL local HTTP Frontend on live localhost ports):
 *      node src/cli.mjs demo --out-dir /tmp/pr-delivery-visual-demo
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { launchBrowser, VisualVerifyDriver } from "./driver.mjs";
import { EnvOrchestrator } from "./env_orchestrator.mjs";
import { parseOpenSpec, renderVisualVerifyScript } from "./openspec_parser.mjs";

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function buildDemoFrontendHtml(beOrigin) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Site Blocklist — Full-Stack Local Visual Verify</title>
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
    .chip { display: inline-flex; align-items: center; gap: 6px; background: #1d4ed8; color: #fff; padding: 6px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #065f46; color: #a7f3d0; }
    .error { color: #fda4af; font-size: 13px; min-height: 20px; margin-bottom: 10px; }
    .footer { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #334155; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Blocklist Quick Add (Live Local FE -> Local BE)</h1>
    <div class="sub">Live API Target: <code>${beOrigin}</code> (real HTTP fetch calls verified in network-proof.json)</div>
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
      if (!res.ok) {
        err.textContent = data.error;
        return;
      }
      input.value = "";
      render(data);
    });

    document.getElementById("save-btn").addEventListener("click", async () => {
      const res = await fetch(API + "/api/blocklists/save", { method: "POST" });
      const data = await res.json();
      render(data);
    });
  </script>
</body>
</html>`;
}

function startLocalFullstackDemoServers() {
  const sites = new Set();

  const beServer = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.method === "POST" && req.url === "/api/blocklists/sites") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        const parts = String(parsed.raw || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const invalid = parts.filter((p) => !/^\d+$/.test(p));
        if (invalid.length > 0) {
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
      const bePort = beServer.address().port;
      const beUrl = `http://127.0.0.1:${bePort}`;
      const html = buildDemoFrontendHtml(beUrl);
      const feServer = http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      });
      feServer.listen(0, "127.0.0.1", () => {
        const fePort = feServer.address().port;
        const feUrl = `http://127.0.0.1:${fePort}`;
        resolve({
          feUrl,
          beUrl,
          close: () => {
            feServer.close();
            beServer.close();
          },
        });
      });
    });
  });
}

async function runFullstackDemo(outDir, headed) {
  const servers = await startLocalFullstackDemoServers();
  const orchestrator = new EnvOrchestrator({
    envMode: "fullstack-local",
    feUrl: servers.feUrl,
    beUrl: servers.beUrl,
    beHealthUrl: `${servers.beUrl}/health`,
  });

  try {
    const envMeta = await orchestrator.prepare();
    const playwright = await import("playwright-core");
    const browser = await launchBrowser(playwright, { headless: !headed });
    const viewport = { width: 1280, height: 720 };
    const context = await browser.newContext({
      viewport,
      recordVideo: { dir: outDir, size: viewport },
    });
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir,
      title: "Full-Stack Local FE -> BE Quick Add Verification",
      viewport,
      envMeta,
    });

    try {
      await driver.init();
      await page.goto(envMeta.feUrl, { waitUntil: "networkidle" });
      await driver.step("SETUP", `Truy cập trực tiếp FE local ${envMeta.feUrl} kết nối BE local ${envMeta.beUrl}`, 600);

      await driver.type(
        page.locator("#site-input"),
        "1024, 2048, 4096",
        "AC-1",
        'Nhập Site IDs hợp lệ "1024, 2048, 4096" và gọi API POST /api/blocklists/sites ở BE local'
      );
      await driver.click(
        page.locator("#add-btn"),
        "AC-1",
        'Bấm "Add Sites" -> chờ phản hồi HTTP 200 từ BE local và render 3 chip-token'
      );
      await page.waitForFunction(() => document.querySelectorAll("#chip-list .chip").length === 3);
      await driver.captureAC(
        "AC-1",
        page.locator("#chip-list"),
        "BE local trả 200 OK và FE render đủ 3 chip-token (Site #1024, #2048, #4096)"
      );

      await driver.type(
        page.locator("#site-input"),
        "abc-bad",
        "AC-2",
        'Nhập dữ liệu sai định dạng "abc-bad" để kiểm tra BE local trả HTTP 422'
      );
      await driver.click(
        page.locator("#add-btn"),
        "AC-2",
        'Bấm "Add Sites" -> xác nhận BE trả 422 và FE hiển thị lỗi đúng AC-2'
      );
      await page.waitForFunction(() =>
        (document.getElementById("error-msg")?.textContent || "").includes("abc-bad")
      );
      await driver.captureAC(
        "AC-2",
        page.locator("#error-msg"),
        'BE local trả HTTP 422 và FE hiển thị rõ "Invalid Site ID(s) rejected: abc-bad"'
      );

      await driver.click(
        page.locator("#save-btn"),
        "AC-3",
        'Bấm "Save Changes" gọi POST /api/blocklists/save và cập nhật badge quota'
      );
      await page.waitForFunction(() =>
        (document.getElementById("quota-badge")?.textContent || "").includes("Saved (3 / 50")
      );
      await driver.captureAC(
        "AC-3",
        page.locator("#quota-badge"),
        'POST /api/blocklists/save trả 200 OK — badge quota cập nhật "Saved (3 / 50 Custom Sites)"'
      );

      await driver.step("DONE", "Hoàn tất verify full-stack local 3/3 AC + xác thực network origin", 700);
      const result = await driver.finalize(context);
      console.log("[PASS] Full-stack local visual verification completed!");
      console.log("  Video:", result.videoPath);
      console.log("  Subtitles:", result.srtPath);
      console.log("  Network Proof:", result.networkProofPath);
      console.log("  Verified API Calls:", result.networkAudit.totalApiCalls);
      console.log("  Evidence Table:", result.tablePath);
    } finally {
      await browser.close();
    }
  } finally {
    await orchestrator.teardown();
    servers.close();
  }
}

async function runAuthSave(targetUrl, outPath) {
  if (!targetUrl || !outPath) {
    throw new Error("auth-save requires --url <login-url> and --out <auth-state.json>");
  }
  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  try {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
    console.log(`[AUTH] Browser opened at ${targetUrl}`);
    console.log("[AUTH] Complete login manually in Chrome, then press ENTER here to save storageState...");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await new Promise((resolve) => rl.question("", () => { rl.close(); resolve(); }));
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    await context.storageState({ path: outPath });
    console.log(`[OK] Saved authenticated browser state -> ${outPath} (keep gitignored!)`);
  } finally {
    await browser.close();
  }
}

async function runUserScript(scriptPath, flags) {
  const absScript = path.resolve(scriptPath);
  if (!fs.existsSync(absScript)) {
    throw new Error(`Verification script not found: ${absScript}`);
  }
  const envMode = flags["env-mode"];
  if (!envMode) {
    throw new Error(
      "--env-mode is required: choose 'deployed', 'fe-local-be-dev', or 'fullstack-local'."
    );
  }

  const orchestrator = new EnvOrchestrator({
    envMode,
    feUrl: flags["fe-url"] || flags.url,
    beUrl: flags["be-url"],
    feHealthUrl: flags["fe-health-url"],
    beHealthUrl: flags["be-health-url"],
    feCmd: flags["fe-cmd"],
    feCwd: flags["fe-cwd"],
    beCmd: flags["be-cmd"],
    beCwd: flags["be-cwd"],
  });

  const outDir = flags["out-dir"] || "/tmp/pr-delivery-visual-run";
  const storageState = flags["storage-state"];
  if (storageState && !fs.existsSync(storageState)) {
    throw new Error(`Storage state file not found: ${storageState}. Run 'auth-save' first.`);
  }

  const mod = await import(pathToFileURL(absScript).href);
  if (typeof mod.run !== "function") {
    throw new Error(`Script ${absScript} must export 'async function run(page, driver, env)'.`);
  }

  try {
    const envMeta = await orchestrator.prepare();
    const playwright = await import("playwright-core");
    const browser = await launchBrowser(playwright, { headless: !flags.headed });
    const viewport = { width: 1280, height: 720 };
    const ctxOpts = {
      viewport,
      recordVideo: { dir: outDir, size: viewport },
    };
    if (storageState) {
      ctxOpts.storageState = storageState;
    }
    const context = await browser.newContext(ctxOpts);
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir,
      title: mod.title || path.basename(absScript),
      viewport,
      envMeta,
    });

    try {
      await driver.init();
      await mod.run(page, driver, envMeta);
      const result = await driver.finalize(context);
      console.log("[PASS] Real-environment visual verification completed!");
      console.log("  Env Mode:", envMeta.envMode, "| FE:", envMeta.feUrl, "| BE:", envMeta.beUrl);
      console.log("  Video:", result.videoPath);
      console.log("  Network Proof:", result.networkProofPath, `(${result.networkAudit.totalApiCalls} API calls)`);
      console.log("  Evidence Table:", result.tablePath);
    } finally {
      await browser.close();
    }
  } finally {
    await orchestrator.teardown();
  }
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || flags.help) {
    console.log(`Usage:
  node src/cli.mjs scaffold <spec.md> --out <verify-script.mjs>
  node src/cli.mjs auth-save --url <login-url> --out <site.auth.json>
  node src/cli.mjs run <verify-script.mjs> --env-mode <deployed|fe-local-be-dev|fullstack-local> \\
    [--url <domain> | --fe-url <http://localhost:PORT> --be-url <BE_URL>] \\
    [--fe-cmd "<cmd>" --fe-cwd <dir>] [--be-cmd "<cmd>" --be-cwd <dir>] \\
    [--storage-state <site.auth.json>] --out-dir <dir> [--headed]
  node src/cli.mjs demo --out-dir <dir> [--headed]`);
    process.exit(0);
  }

  if (cmd === "scaffold") {
    const specPath = positional[1];
    const outPath = flags.out;
    if (!specPath || !outPath) {
      console.error("[ERROR] scaffold requires <spec.md> and --out <verify-script.mjs>");
      process.exit(2);
    }
    const content = fs.readFileSync(specPath, "utf-8");
    const scenarios = parseOpenSpec(content);
    const code = renderVisualVerifyScript(scenarios, {
      specName: path.basename(specPath, path.extname(specPath)),
    });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, code, "utf-8");
    console.log(`[OK] Scaffolded ${scenarios.length} OpenSpec scenario(s) -> ${outPath}`);
    return;
  }

  if (cmd === "auth-save") {
    await runAuthSave(flags.url, flags.out);
    return;
  }

  if (cmd === "demo") {
    const outDir = flags["out-dir"] || "/tmp/pr-delivery-visual-demo";
    await runFullstackDemo(outDir, Boolean(flags.headed));
    return;
  }

  if (cmd === "run") {
    const scriptPath = positional[1];
    if (!scriptPath) {
      console.error("[ERROR] run requires <verify-script.mjs>");
      process.exit(2);
    }
    await runUserScript(scriptPath, flags);
    return;
  }

  console.error(`[ERROR] Unknown command: ${cmd}`);
  process.exit(2);
}

main().catch((err) => {
  console.error(`[ALERT] visual-verify failed: ${err.message}`);
  process.exit(1);
});
