/**
 * Real Browser Playwright E2E Suite:
 *   1. Real 3-Server Multi-App Verification (Backend + Advertiser + Publisher on ephemeral ports,
 *      remapped localhost->127.0.0.1 cookies & localStorage, driver.switchApp() isolation, 0 leaked PIDs).
 *   2. Live Delivery Console UI Smoke Test (all 4 tabs, dynamic multi-app bindings, Discard safety,
 *      0 console errors, 0 page errors, 0 horizontal overflow, 0 'AI' text).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig, saveConfig } from "../dist/src/console/config-store.js";
import { createConsoleServer } from "../dist/src/console/server.js";
import { inspectPortOwners } from "../dist/src/env-orchestrator.js";
import { launchBrowser } from "../dist/src/visual-driver.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI = path.join(REPO_ROOT, "bin", "pr-delivery.mjs");

test("E2E (Playwright): Real 3-server Multi-App verify (ephemeral ports, remapped auth, switchApp isolation, 0 leaks)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-multiapp-"));
  try {
    const beScript = path.join(tmp, "be-server.cjs");
    fs.writeFileSync(
      beScript,
      `const http = require("http");
const state = { campaigns: [] };
const srv = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  if (req.url === "/health") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); return; }
  if (req.method === "POST" && req.url === "/api/campaigns") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if ((req.headers.authorization || "") !== "Bearer adv-jwt-999") { res.writeHead(401); res.end('{"error":"bad adv"}'); return; }
      const item = JSON.parse(body || "{}");
      state.campaigns.push(item.name || "Untitled");
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ campaigns: state.campaigns }));
    });
    return;
  }
  if (req.method === "GET" && req.url === "/api/publisher/feed") {
    if ((req.headers.authorization || "") !== "Bearer pub-jwt-777") { res.writeHead(401); res.end('{"error":"bad pub"}'); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ feed: state.campaigns }));
    return;
  }
  res.writeHead(404); res.end("not found");
});
srv.listen(Number(process.env.PORT), "127.0.0.1");
`,
      "utf-8"
    );

    const advScript = path.join(tmp, "adv-server.cjs");
    fs.writeFileSync(
      advScript,
      `const http = require("http");
const API = process.env.VERIFY_BACKEND_URL;
const srv = http.createServer((req, res) => {
  const cookie = req.headers.cookie || "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(\`<!doctype html><html><body>
    <h1>Advertiser Portal</h1>
    <div id="adv-cookie">\${cookie}</div>
    <div id="adv-ls"></div>
    <button id="create-btn" type="button">Create Campaign</button>
    <div id="adv-result"></div>
    <script>
      const jwt = localStorage.getItem("jwt") || "";
      document.getElementById("adv-ls").textContent = jwt;
      document.getElementById("create-btn").addEventListener("click", async () => {
        const r = await fetch(\${JSON.stringify(API)} + "/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + jwt },
          body: JSON.stringify({ name: "Summer Promo 2026" })
        });
        const d = await r.json();
        document.getElementById("adv-result").textContent = "CREATED:" + (d.campaigns || []).join(",");
      });
    </script>
  </body></html>\`);
});
srv.listen(Number(process.env.PORT), "127.0.0.1");
`,
      "utf-8"
    );

    const pubScript = path.join(tmp, "pub-server.cjs");
    fs.writeFileSync(
      pubScript,
      `const http = require("http");
const API = process.env.VERIFY_BACKEND_URL;
const srv = http.createServer((req, res) => {
  const cookie = req.headers.cookie || "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(\`<!doctype html><html><body>
    <h1>Publisher Portal</h1>
    <div id="pub-cookie">\${cookie}</div>
    <div id="pub-ls"></div>
    <button id="load-btn" type="button">Load Feed</button>
    <div id="pub-result"></div>
    <script>
      const jwt = localStorage.getItem("jwt") || "";
      document.getElementById("pub-ls").textContent = jwt;
      document.getElementById("load-btn").addEventListener("click", async () => {
        const r = await fetch(\${JSON.stringify(API)} + "/api/publisher/feed", {
          headers: { "Authorization": "Bearer " + jwt }
        });
        const d = await r.json();
        document.getElementById("pub-result").textContent = "FEED:" + (d.feed || []).join(",");
      });
    </script>
  </body></html>\`);
});
srv.listen(Number(process.env.PORT), "127.0.0.1");
`,
      "utf-8"
    );

    const advAuth = path.join(tmp, "adv.auth.json");
    const pubAuth = path.join(tmp, "pub.auth.json");
    fs.writeFileSync(
      advAuth,
      JSON.stringify({
        cookies: [{ name: "role_sid", value: "adv-cookie-111", domain: "localhost", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }],
        origins: [{ origin: "http://localhost:5173", localStorage: [{ name: "jwt", value: "adv-jwt-999" }] }],
      }),
      "utf-8"
    );
    fs.writeFileSync(
      pubAuth,
      JSON.stringify({
        cookies: [{ name: "role_sid", value: "pub-cookie-222", domain: "localhost", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }],
        origins: [{ origin: "http://localhost:5174", localStorage: [{ name: "jwt", value: "pub-jwt-777" }] }],
      }),
      "utf-8"
    );

    const cfgPath = path.join(tmp, "config.json");
    const outDir = path.join(tmp, "evidence-out");
    saveConfig(
      {
        activeProfileId: "adplat",
        evidenceRoot: tmp,
        profiles: [
          {
            id: "adplat",
            name: "AdPlatform E2E",
            repo: "org/adplat",
            envMode: "fullstack-local",
            portPolicy: "ephemeral",
            feUrl: "",
            beUrl: "http://127.0.0.1:8080",
            feHealthUrl: "",
            beHealthUrl: "http://127.0.0.1:8080/health",
            feCmd: "",
            feCwd: "",
            beCmd: `node ${JSON.stringify(beScript)}`,
            beCwd: tmp,
            verifyScript: "",
            storageState: "",
            ignoreOrigins: "",
            testCmd: "",
            apps: [
              { id: "advertiser", name: "Advertiser", url: "http://127.0.0.1:5173", healthUrl: "", cmd: `node ${JSON.stringify(advScript)}`, cwd: tmp, storageState: advAuth, testCmd: "", repo: "" },
              { id: "publisher", name: "Publisher", url: "http://127.0.0.1:5174", healthUrl: "", cmd: `node ${JSON.stringify(pubScript)}`, cwd: tmp, storageState: pubAuth, testCmd: "", repo: "" },
            ],
          },
        ],
      },
      cfgPath
    );

    const verifyScript = path.join(tmp, "verify-cross-portal.mjs");
    fs.writeFileSync(
      verifyScript,
      `export const title = "Real 3-Server Multi-App E2E (Advertiser -> Publisher)";
export async function run(page, driver, env) {
  await page.goto(env.apps.advertiser.url, { waitUntil: "networkidle" });
  const advCookie = await page.locator("#adv-cookie").textContent();
  const advLs = await page.locator("#adv-ls").textContent();
  if (!advCookie.includes("role_sid=adv-cookie-111")) throw new Error("Advertiser cookie not remapped: " + advCookie);
  if (advLs !== "adv-jwt-999") throw new Error("Advertiser localStorage not remapped: " + advLs);

  await driver.click(page.locator("#create-btn"), "AC-1", "Advertiser creates Summer Promo 2026 via ephemeral BE");
  await page.waitForFunction(() => document.getElementById("adv-result").textContent.includes("Summer Promo 2026"));
  await driver.captureAC("AC-1", page.locator("#adv-result"), "Advertiser created campaign with remapped auth");

  await driver.switchApp("publisher", { waitUntil: "networkidle" });
  const pubCookie = await page.locator("#pub-cookie").textContent();
  const pubLs = await page.locator("#pub-ls").textContent();
  if (pubCookie.includes("adv-cookie-111")) throw new Error("Advertiser cookie leaked into Publisher: " + pubCookie);
  if (!pubCookie.includes("role_sid=pub-cookie-222")) throw new Error("Publisher cookie not remapped: " + pubCookie);
  if (pubLs !== "pub-jwt-777") throw new Error("Publisher localStorage not remapped: " + pubLs);

  await driver.click(page.locator("#load-btn"), "AC-2", "Publisher loads live campaign feed from ephemeral BE");
  await page.waitForFunction(() => document.getElementById("pub-result").textContent.includes("Summer Promo 2026"));
  await driver.captureAC("AC-2", page.locator("#pub-result"), "Publisher sees Advertiser campaign with isolated auth");
}
`,
      "utf-8"
    );

    execFileSync(
      "node",
      [
        CLI,
        "verify",
        verifyScript,
        "--env-mode",
        "fullstack-local",
        "--profile",
        "adplat",
        "--apps",
        "advertiser,publisher",
        "--port-policy",
        "ephemeral",
        "--require-api-calls",
        "--out-dir",
        outDir,
      ],
      {
        env: { ...process.env, PR_DELIVERY_CONFIG_FILE: cfgPath },
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    const np = JSON.parse(fs.readFileSync(path.join(outDir, "network-proof.json"), "utf-8"));
    assert.equal(np.audit.originValid, true);
    assert.equal(np.audit.totalApiCalls, 2);
    assert.equal(np.audit.serverErrors.length, 0);
    assert.equal(Object.keys(np.environment.apps).length, 2);

    const md = fs.readFileSync(path.join(outDir, "evidence-table.md"), "utf-8");
    assert.match(md, /Frontend Apps \(2\)/);
    assert.match(md, /`advertiser`/);
    assert.match(md, /`publisher`/);
    assert.ok(fs.existsSync(path.join(outDir, "AC-1.png")));
    assert.ok(fs.existsSync(path.join(outDir, "AC-2.png")));
    assert.ok(fs.existsSync(path.join(outDir, "demo.mp4")) || fs.existsSync(path.join(outDir, "demo.webm")));

    for (const u of [np.environment.beUrl, np.environment.apps.advertiser.url, np.environment.apps.publisher.url]) {
      const port = Number(new URL(u).port);
      assert.deepEqual(inspectPortOwners(port), [], `Leaked server process still listening on ephemeral port ${port}!`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("E2E (Playwright): Delivery Console live UI smoke test (4 tabs, multi-app bindings, discard safety, 0 errors/overflow/AI)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-console-ui-"));
  const advDir = path.join(tmp, "adv");
  const pubDir = path.join(tmp, "pub");
  const evRoot = path.join(tmp, "evidence");
  const evRun = path.join(evRoot, "multi-run-1");
  fs.mkdirSync(advDir, { recursive: true });
  fs.mkdirSync(pubDir, { recursive: true });
  fs.mkdirSync(evRun, { recursive: true });

  fs.writeFileSync(
    path.join(evRun, "network-proof.json"),
    JSON.stringify({
      environment: {
        envMode: "fullstack-local",
        portPolicy: "ephemeral",
        feUrl: "http://127.0.0.1:49101",
        beUrl: "http://127.0.0.1:49100",
        expectedApiOrigin: "http://127.0.0.1:49100",
        apps: {
          advertiser: { id: "advertiser", url: "http://127.0.0.1:49101", origin: "http://127.0.0.1:49101" },
          publisher: { id: "publisher", url: "http://127.0.0.1:49102", origin: "http://127.0.0.1:49102" },
        },
      },
      audit: { totalApiCalls: 4, originValid: true, serverErrors: [], wrongOriginCalls: [], ignoredThirdPartyCount: 0, missingApiCalls: false },
      apiCalls: [{ method: "POST", origin: "http://127.0.0.1:49100", pathname: "/api/campaigns", status: 201 }],
    }),
    "utf-8"
  );
  fs.writeFileSync(
    path.join(evRun, "evidence-meta.json"),
    JSON.stringify({
      title: "Cross-Portal Smoke",
      durationSec: 4.2,
      captures: [{ acId: "AC-1", caption: "Publisher renders campaign", passed: true, relativePath: "AC-1.png", videoTimeSec: 1.5 }],
      cues: [{ index: 1, startSec: 0, endSec: 2, text: "[APP:ADVERTISER] Opened" }],
    }),
    "utf-8"
  );
  fs.writeFileSync(
    path.join(evRun, "AC-1.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64")
  );

  const cfgPath = path.join(tmp, "config.json");
  saveConfig(
    {
      evidenceRoot: evRoot,
      activeProfileId: "adplatform",
      profiles: [
        {
          id: "adplatform",
          name: "AdPlatform Multi-App",
          repo: "org/default-repo",
          envMode: "fe-local-be-dev",
          portPolicy: "strict",
          feUrl: "",
          beUrl: "https://dev-api.example.com",
          feHealthUrl: "",
          beHealthUrl: "",
          feCmd: "",
          feCwd: "",
          beCmd: "",
          beCwd: "",
          verifyScript: "",
          storageState: "",
          ignoreOrigins: "",
          testCmd: "",
          apps: [
            { id: "advertiser", name: "Advertiser", url: "http://localhost:5173", healthUrl: "", cmd: "", cwd: advDir, storageState: "", testCmd: "", repo: "org/adv-repo" },
            { id: "publisher", name: "Publisher", url: "http://localhost:5174", healthUrl: "", cmd: "", cwd: pubDir, storageState: "", testCmd: "", repo: "org/pub-repo" },
            { id: "admin", name: "Admin", url: "http://localhost:5175", healthUrl: "", cmd: "", cwd: "", storageState: "", testCmd: "", repo: "org/admin-repo" },
          ],
        },
        {
          id: "other-ws",
          name: "Other Workspace",
          repo: "org/other",
          envMode: "deployed",
          portPolicy: "strict",
          feUrl: "https://other.example.com",
          beUrl: "https://other.example.com",
          feHealthUrl: "",
          beHealthUrl: "",
          feCmd: "",
          feCwd: "",
          beCmd: "",
          beCwd: "",
          verifyScript: "",
          storageState: "",
          ignoreOrigins: "",
          testCmd: "",
          apps: [],
        },
      ],
    },
    cfgPath
  );

  const { server } = createConsoleServer({ configPath: cfgPath });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: true });
  const consoleErrors = [];
  const pageErrors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("dialog", (d) => d.accept());

    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // Quick Start Onboarding Checklist & Interactive Daily Chat Command Builder
    await page.waitForSelector("#onboarding-steps .onb-step");
    assert.equal(await page.locator("#onboarding-steps .onb-step").count(), 4);
    await page.evaluate(() => {
      const card = document.getElementById("onboarding-card");
      if (card) card.open = true;
    });
    await page.selectOption("#onb-cmd-type", "bug");
    await page.fill("#onb-cmd-target", "PROJ-456");
    assert.equal(await page.locator("#onb-cmd-preview").textContent(), "bug PROJ-456");

    assert.equal(await page.locator("#run-repo").inputValue(), "org/adv-repo");
    assert.equal(await page.locator("#btn-auth-save").textContent(), "Save Auth (Advertiser)");

    await page.selectOption("#run-repo-layer", "publisher");
    assert.equal(await page.locator("#run-repo").inputValue(), "org/pub-repo");
    assert.equal(await page.locator("#btn-auth-save").textContent(), "Save Auth (Publisher)");

    await page.selectOption("#run-repo-layer", "admin");
    await page.waitForFunction(() => document.getElementById("openspec-summary").textContent.includes("Working Directory"));
    assert.equal(await page.locator("#run-repo").inputValue(), "org/admin-repo");
    assert.equal(await page.locator("#btn-auth-save").textContent(), "Save Auth (Admin)");

    await page.selectOption("#run-port-policy", "ephemeral");
    assert.equal(await page.locator("#badge-port-policy").textContent(), "port: ephemeral");

    await page.click("#tab-evidence");
    await page.waitForSelector("#env-proof-banner .tag");
    const bannerText = await page.locator("#env-proof-banner").textContent();
    assert.match(bannerText, /advertiser: http:\/\/127\.0\.0\.1:49101/);
    assert.match(bannerText, /publisher: http:\/\/127\.0\.0\.1:49102/);

    await page.click("#tab-env");
    await page.locator("#apps-registry-list input[type='url']").first().fill("http://localhost:9999");
    assert.equal(await page.locator("#unsaved-bar").isVisible(), true);
    await page.selectOption("#header-profile-select", "other-ws");
    await page.waitForFunction(() => document.getElementById("f-name").value === "Other Workspace");
    const diskCfg = loadConfig(cfgPath);
    const savedAdv = diskCfg.profiles.find((p) => p.id === "adplatform").apps.find((a) => a.id === "advertiser");
    assert.equal(savedAdv.url, "http://localhost:5173", "Discarded edit must never leak to disk");

    for (const tabId of ["#tab-runner", "#tab-env", "#tab-evidence", "#tab-logs"]) {
      await page.click(tabId);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, `Horizontal overflow detected on ${tabId}`);
      const bodyText = await page.evaluate(() => document.body.innerText);
      assert.equal(/\bAI\b/.test(bodyText), false, `Found forbidden 'AI' text on ${tabId}`);
    }

    // Verify VI / EN toggle switches Console UI cleanly without horizontal overflow or forbidden 'AI' wording
    await page.click("#btn-lang-vi");
    await page.waitForFunction(() => document.getElementById("tab-env")?.textContent?.includes("Cài đặt dự án"));
    await page.click("#tab-env");
    const viBodyText = await page.evaluate(() => document.body.innerText);
    assert.equal(/\bAI\b/.test(viBodyText), false, "Found forbidden 'AI' text in VI mode");
    assert.equal(await page.locator("#detect-folder-input").count(), 1);
    assert.equal(await page.locator("#btn-auto-detect").count(), 1);
    await page.click("#btn-lang-en");
    await page.waitForFunction(() => document.getElementById("tab-env")?.textContent?.includes("Apps & Env"));

    assert.deepEqual(consoleErrors, []);
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    await new Promise((r) => server.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("E2E (Playwright): Same-origin path-routed switchApp round-trip (adv -> admin -> adv -> public) has zero localStorage leak", async () => {
  const http = await import("node:http");
  const { VisualVerifyDriver, loadRemappedStorageState } = await import("../dist/src/visual-driver.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-sameorigin-"));
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <div id="path">${req.url}</div>
      <div id="ls-dump"></div>
      <script>
        const dump = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          dump[k] = localStorage.getItem(k);
        }
        document.getElementById("ls-dump").textContent = JSON.stringify(dump);
      </script>
    </body></html>`);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${srv.address().port}`;

  const advAuth = path.join(tmp, "adv.auth.json");
  const adminAuth = path.join(tmp, "admin.auth.json");
  fs.writeFileSync(
    advAuth,
    JSON.stringify({
      cookies: [],
      origins: [{ origin, localStorage: [{ name: "role", value: "adv" }, { name: "adv_key", value: "A1" }] }],
    }),
    "utf-8"
  );
  fs.writeFileSync(
    adminAuth,
    JSON.stringify({
      cookies: [],
      origins: [{ origin, localStorage: [{ name: "role", value: "admin" }, { name: "admin_key", value: "B2" }] }],
    }),
    "utf-8"
  );

  const playwright = await import("playwright-core");
  const browser = await launchBrowser(playwright, { headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      storageState: loadRemappedStorageState(advAuth, origin, origin),
    });
    const page = await context.newPage();
    const driver = new VisualVerifyDriver(page, {
      outDir: path.join(tmp, "ev"),
      envMeta: {
        envMode: "deployed",
        feUrl: `${origin}/adv`,
        beUrl: origin,
        expectedApiOrigin: origin,
        apps: {
          adv: { id: "adv", url: `${origin}/adv`, origin, storageState: advAuth },
          admin: { id: "admin", url: `${origin}/admin`, origin, storageState: adminAuth },
          public: { id: "public", url: `${origin}/public`, origin },
        },
      },
    });
    await driver.init();
    await page.goto(`${origin}/adv`, { waitUntil: "networkidle" });
    assert.deepEqual(JSON.parse(await page.locator("#ls-dump").textContent()), { role: "adv", adv_key: "A1" });

    await driver.switchApp("admin", { waitUntil: "networkidle" });
    assert.deepEqual(JSON.parse(await page.locator("#ls-dump").textContent()), { role: "admin", admin_key: "B2" });

    await driver.switchApp("adv", { waitUntil: "networkidle" });
    assert.deepEqual(JSON.parse(await page.locator("#ls-dump").textContent()), { role: "adv", adv_key: "A1" });

    await driver.switchApp("public", { waitUntil: "networkidle" });
    assert.deepEqual(JSON.parse(await page.locator("#ls-dump").textContent()), {});

    await context.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
