#!/usr/bin/env node
/**
 * CLI for Playwright Visual Verification & OpenSpec Scaffolding.
 *
 * Commands:
 *   node src/cli.mjs scaffold <spec.md> --out <verify-script.mjs>
 *   node src/cli.mjs run <verify-script.mjs> --out-dir <evidence-dir> [--headed]
 *   node src/cli.mjs demo --out-dir <evidence-dir> [--headed]
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser, VisualVerifyDriver } from "./driver.mjs";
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

const DEMO_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Site Blocklist — Visual Verify Demo</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #f8fafc; padding: 36px 48px; }
    .card { max-width: 820px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    h1 { margin: 0 0 6px; font-size: 22px; }
    .sub { color: #94a3b8; font-size: 14px; margin-bottom: 22px; }
    .row { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; }
    input { flex: 1; background: #0f172a; border: 1.5px solid #475569; color: #f8fafc; padding: 11px 14px; border-radius: 8px; font-size: 15px; }
    button { background: #2563eb; color: #fff; border: none; padding: 11px 18px; border-radius: 8px; font-size: 14px; font-weight: 700; cursor: pointer; }
    button:hover { background: #1d4ed8; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; min-height: 44px; padding: 10px; background: #0f172a; border: 1px dashed #334155; border-radius: 10px; margin-bottom: 18px; }
    .chip { display: inline-flex; align-items: center; gap: 6px; background: #1d4ed8; color: #fff; padding: 6px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }
    .badge-ok { background: #065f46; color: #a7f3d0; }
    .badge-warn { background: #92400e; color: #fde68a; }
    .error { color: #fda4af; font-size: 13px; min-height: 20px; margin-bottom: 10px; }
    .footer { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #334155; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Blocklist Quick Add (Visual Verify Demo)</h1>
    <div class="sub">Interactive sandbox verifying AC-1 (chip-token input), AC-2 (duplicate/invalid guard), and AC-3 (live quota badge).</div>
    <div class="row">
      <input id="site-input" placeholder="Enter Site IDs (comma-separated, e.g. 1024, 2048)" />
      <button id="add-btn" type="button">Add Sites</button>
    </div>
    <div id="error-msg" class="error"></div>
    <div id="chip-list" class="chips"></div>
    <div class="footer">
      <div>Quota: <span id="quota-badge" class="badge badge-ok">0 / 50 Custom Sites</span></div>
      <button id="save-btn" type="button">Save Changes</button>
    </div>
  </div>
  <script>
    const sites = new Set();
    const input = document.getElementById("site-input");
    const err = document.getElementById("error-msg");
    const chips = document.getElementById("chip-list");
    const quota = document.getElementById("quota-badge");

    function render() {
      chips.innerHTML = "";
      for (const s of sites) {
        const el = document.createElement("span");
        el.className = "chip";
        el.textContent = "Site #" + s;
        chips.appendChild(el);
      }
      quota.textContent = sites.size + " / 50 Custom Sites";
    }

    document.getElementById("add-btn").addEventListener("click", () => {
      err.textContent = "";
      const parts = input.value.split(",").map(s => s.trim()).filter(Boolean);
      const invalid = [];
      for (const p of parts) {
        if (!/^\\d+$/.test(p)) {
          invalid.push(p);
        } else {
          sites.add(p);
        }
      }
      if (invalid.length) {
        err.textContent = "Invalid Site ID(s) rejected: " + invalid.join(", ");
      } else {
        input.value = "";
      }
      render();
    });

    document.getElementById("save-btn").addEventListener("click", () => {
      quota.className = "badge badge-ok";
      quota.textContent = "Saved (" + sites.size + " / 50 Custom Sites)";
    });
  </script>
</body>
</html>`;

async function runDemo(outDir, headed) {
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
    title: "Quick Add Chip-Token & Validation Demo",
    viewport,
  });

  try {
    await driver.init();
    await page.setContent(DEMO_HTML, { waitUntil: "domcontentloaded" });
    await driver.step("SETUP", "Open Quick Add page and verify initial empty state", 600);

    // AC-1: Type valid Site IDs clearly & click Add
    await driver.type(
      page.locator("#site-input"),
      "1024, 2048, 4096",
      "AC-1",
      'Nhập danh sách Site IDs hợp lệ "1024, 2048, 4096" vào ô Quick Add'
    );
    await driver.click(
      page.locator("#add-btn"),
      "AC-1",
      'Bấm nút "Add Sites" để chuyển thành danh sách chip-token'
    );
    const chipCount = await page.locator("#chip-list .chip").count();
    if (chipCount !== 3) throw new Error(`AC-1 failed: expected 3 chips, got ${chipCount}`);
    await driver.captureAC(
      "AC-1",
      page.locator("#chip-list"),
      "3 Site IDs hiển thị thành công dưới dạng chip-token (Site #1024, #2048, #4096)"
    );

    // AC-2: Enter invalid Site ID and verify rejection banner
    await driver.type(
      page.locator("#site-input"),
      "abc-bad",
      "AC-2",
      'Nhập dữ liệu sai định dạng "abc-bad" để kiểm tra validation guard'
    );
    await driver.click(
      page.locator("#add-btn"),
      "AC-2",
      'Bấm "Add Sites" và xác nhận hệ thống chặn Site ID không hợp lệ'
    );
    const errText = (await page.locator("#error-msg").textContent()) || "";
    if (!errText.includes("abc-bad")) throw new Error(`AC-2 failed: missing error for abc-bad`);
    await driver.captureAC(
      "AC-2",
      page.locator("#error-msg"),
      'Thông báo lỗi hiển thị rõ "Invalid Site ID(s) rejected: abc-bad" và không thêm chip rác'
    );

    // AC-3: Save and confirm quota badge updates
    await driver.click(
      page.locator("#save-btn"),
      "AC-3",
      'Bấm "Save Changes" và xác nhận badge quota cập nhật "Saved (3 / 50 Custom Sites)"'
    );
    const quotaText = (await page.locator("#quota-badge").textContent()) || "";
    if (!quotaText.includes("Saved (3 / 50")) {
      throw new Error(`AC-3 failed: unexpected quota text '${quotaText}'`);
    }
    await driver.captureAC(
      "AC-3",
      page.locator("#quota-badge"),
      'Badge quota cập nhật chính xác trạng thái "Saved (3 / 50 Custom Sites)"'
    );

    await driver.step("DONE", "Hoàn tất verify 3/3 AC — Xuất video & bảng evidence PR", 700);
    const result = await driver.finalize(context);
    console.log("[PASS] Visual verification completed!");
    console.log("  Video:", result.videoPath);
    console.log("  Subtitles:", result.srtPath);
    console.log("  Evidence Table:", result.tablePath);
    for (const c of result.captures) {
      console.log(`  Screenshot [${c.acId}]: ${c.filePath}`);
    }
  } finally {
    await browser.close();
  }
}

async function runUserScript(scriptPath, outDir, headed) {
  const absScript = path.resolve(scriptPath);
  if (!fs.existsSync(absScript)) {
    throw new Error(`Verification script not found: ${absScript}`);
  }
  const mod = await import(pathToFileURL(absScript).href);
  if (typeof mod.run !== "function") {
    throw new Error(`Script ${absScript} must export 'async function run(page, driver)'.`);
  }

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
    title: mod.title || path.basename(absScript),
    viewport,
  });

  try {
    await driver.init();
    await mod.run(page, driver);
    const result = await driver.finalize(context);
    console.log("[PASS] Visual verification completed!");
    console.log("  Video:", result.videoPath);
    console.log("  Subtitles:", result.srtPath);
    console.log("  Evidence Table:", result.tablePath);
  } finally {
    await browser.close();
  }
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || flags.help) {
    console.log(`Usage:
  node src/cli.mjs scaffold <spec.md> --out <verify-script.mjs>
  node src/cli.mjs run <verify-script.mjs> --out-dir <dir> [--headed]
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

  if (cmd === "demo") {
    const outDir = flags["out-dir"] || "/tmp/pr-delivery-visual-demo";
    await runDemo(outDir, Boolean(flags.headed));
    return;
  }

  if (cmd === "run") {
    const scriptPath = positional[1];
    const outDir = flags["out-dir"] || "/tmp/pr-delivery-visual-run";
    if (!scriptPath) {
      console.error("[ERROR] run requires <verify-script.mjs>");
      process.exit(2);
    }
    await runUserScript(scriptPath, outDir, Boolean(flags.headed));
    return;
  }

  console.error(`[ERROR] Unknown command: ${cmd}`);
  process.exit(2);
}

main().catch((err) => {
  console.error(`[ALERT] visual-verify failed: ${err.message}`);
  process.exit(1);
});
