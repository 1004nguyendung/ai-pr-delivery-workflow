# Rules Change Log (A2)

Tracks every revision to `rules/engineering-rules.md`, `rules/adversarial-review-rules.md`, and `rules/ac-evidence-rules.md`, including what triggered the change and which outdated patterns were retired or tightened.

---

## Maintenance Cadence & Retirement Criteria
- **Review trigger:** Whenever an AI run misses a review issue, produces noisy/false-positive output, triggers >2 bot review rounds, or misses AC evidence.
- **Retirement / rewrite criteria:** Any rule that causes repeated friction without catching real defects across 3 consecutive runs is tightened, narrowed to a specific step, or removed.

---

## Version History

### `v2.8.1` — 2026-12-07 (Deterministic Vietnamese Chat Directive & Instant Language Persistence)
- **CLI Language Directive (`src/commands/intake.ts`):** When `language: "vi"` is set in `~/.pr-delivery-config.json`, `pr-delivery ticket` and `pr-delivery intake` now emit `[LANGUAGE: vi]` at the top of structured output so every coding agent (Antigravity, Claude Code, Codex, Cursor) deterministically responds in Vietnamese on every run.
- **Instant `PUT /api/language` Persistence (`src/console/server.ts`, `src/console/public/js/env-tab.js`):** Clicking `VI` / `EN` in the Console sidebar now saves `language` atomically to `~/.pr-delivery-config.json` immediately even while the user has unsaved workspace form edits.
- **Strengthened `SKILL.md` & `rules/global-triggers.md`:** Promoted the Mandatory Output Language Rule to the top of trigger rules so follow-up turns and Checkpoint 1/2 prompts always stay in Vietnamese.

### `v2.8.0` — 2026-12-07 (Auto-Detect Workspace Setup, Simplified Minimal Env UI & Full VI/EN Language Support)
- **Zero-Friction Workspace Auto-Detector (`src/console/workspace-detector.ts`, `POST /api/detect-workspace`):**
  - Scans any local project folder (monorepo `apps/*` or single frontend/backend repo) to automatically fill Workspace Name, GitHub Repo (supports HTTPS + SSH host aliases), frontend portals, Vite/Next explicit ports, Start/Test commands, auto-managed auth paths, and public `*_API_URL` from `.env*` without ever reading secrets.
- **Simplified Minimal `Apps & Environments` UI (`src/console/public/index.html`, `js/env-tab.js`):**
  - Replaced overwhelming 25-field wall with 4 clean steps: (1) Auto-Detect from Project Folder, (2) Frontend Apps (only 3 visible fields: Name, URL, Folder + Login button), (3) Backend & Environment (3 visible fields; local BE fields shown only in `fullstack-local`), (4) Backlog Connection (2 fields). All advanced overrides (`Start/Test Cmd`, `Health URL`, `Auth Session file`, `Port Policy`, `Slack Webhook`, `Storage Paths`) stay 100% preserved inside collapsible `Advanced` sections — zero breaking changes to config schema or CLI.
- **Vietnamese (`VI` / `EN`) Support Across Console UI & Chat Skill (`js/i18n.js`, `src/console/config-store.ts`, `skills/pr-delivery/SKILL.md`, `rules/global-triggers.md`):**
  - Added `EN | VI` toggle in the Console sidebar footer (persisted as `language` in `~/.pr-delivery-config.json`).
  - Added Response Language Rule in `SKILL.md` and `rules/global-triggers.md` so chat reports (Phase 0 Audit, Q&A Table, OpenSpec Summary, Checkpoints 1 & 2) automatically respond in clear Vietnamese whenever `language === "vi"` or the user prompt/Backlog ticket is Vietnamese.
  - Verified **47/47** unit/integration tests + **3/3** Playwright E2E tests (including `VI`/`EN` switch & zero-`AI` branding check).

### `v2.7.4` — 2026-12-07 (Monorepo OpenSpec & Lockfile Root Resolution)
- **Monorepo Sub-App Support (`src/openspec-bridge.ts`, `src/commands/intake.ts`, `src/console/runner-commands.ts`):**
  - Added `resolveOpenSpecRoot()` so running `openspec list | validate | scaffold | archive | init-local` from a monorepo sub-app directory (e.g. `<repo>/apps/advertiser`) automatically walks up within the enclosing `.git` boundary to discover `<repo>/openspec/` instead of failing with `No openspec/ directory found` or creating duplicate nested `openspec/` folders. Never escapes above `.git` or outside non-Git directories.
  - Enhanced `detectProjectTestCommand()` to detect `yarn.lock` / `pnpm-lock.yaml` / `bun.lock` up to the enclosing `.git` root so monorepo sub-apps resolve the right package manager (`yarn test` / `pnpm test` / `bun test`).
  - Added regression test (`tests/openspec-and-installer.test.ts`; **46/46** unit/integration tests + **3/3** Playwright E2E).

### `v2.7.3` — 2026-12-06 (Interactive Quick Start Checklist, Daily Chat Command Builder & Windows CI Fix)
- **Zero-Friction Member Onboarding in Console (`src/console/setup-status.ts`, `src/console/public/js/onboarding.js`, `src/console/public/index.html`):**
  - Added live `GET /api/setup-status` endpoint inspecting real local machine state (Antigravity/Claude skill + trigger rule links, global `pr-delivery` CLI, workspace App URL/Working Directory/Backend config, Backlog credentials, App/GitHub auth sessions, and recorded evidence runs).
  - Added collapsible **Quick Start & Daily Chat Commands** card at the top of the **Workspace** tab (auto-open when setup is incomplete, auto-collapsed once 4/4 core checks pass) with 1-click navigation/action buttons (`Copy Install Cmd`, `Open Apps & Env`, `Set Backlog Key`, `Run Full-Stack Demo`, `Save App Auth`, `Save GitHub Auth`) and an interactive **Daily Chat Command Builder** explicitly clarifying where to paste `task`/`bug`/`qa`/`pr`/`epic` commands (Antigravity `agy` or Claude Code `claude` chat opened in the project repository — not raw bash/zsh).
- **Windows CI Fix & Docs:**
  - `tests/env-and-visual.test.ts`: Fixed `Regression (v2.6.6)` invoking `install.ps1` with non-existent `-Yes -Agents codex` parameters and switched to `PR_DELIVERY_HOME` so Windows CI passes all **45/45 tests**.
  - `README.md`: Added explicit callout clarifying where & how to type shorthand daily commands (`agy`/`claude` chat vs raw terminal) and updated test count to **45**.

### `v2.7.2` — 2026-12-06 (UX Polish: Explicit Missing GitHub Auth Warning, Config Load Warning & Unique Custom App IDs)
- `src/commands/upload.ts`: Emits an explicit `[WARN]` when uploading to a GitHub PR with screenshots/video but no configured GitHub auth state (`--github-auth` / Save GitHub Auth).
- `src/console/config-store.ts`: Emits a `[WARN]` to `stderr` instead of silently resetting when `~/.pr-delivery-config.json` fails JSON parsing or validation.
- `src/console/public/js/env-tab.js`: Ensures `+ Custom App` generates non-colliding `app-<n>` IDs after removing earlier custom apps.

### `v2.7.1` — 2026-12-06 (Pass 3 Hardening: External `run-tests` Guard, `noUnusedLocals`, `--storage-state` Preservation & Strict Input Validation)
- `src/console/runner-commands.ts`: Blocked external repositories with no auto-detected test runner from silently falling back to workflow self-tests (`[BLOCKED] Could not auto-detect a test command...`).
- `tsconfig.json` & `tests/*.test.ts`: Enabled `"noUnusedLocals": true` and pruned all unused imports across every split test suite.
- `src/commands/verify.ts` & `src/env-orchestrator.ts`: Propagated explicit CLI `--storage-state` overrides into `apps[0]` / single-app `default` metadata so `switchApp()` round-trips preserve the override.
- `src/ticket-intake.ts` & `src/console/config-store.ts`: Tightened `isValidBacklogHost()` to RFC-valid single-label subdomains, updated stale Console tab error copy, and validated `webhookUrl` as valid `http(s)://`.
- `src/console/runner.ts` & `src/console/public/js/env-tab.js`: Made double-click `Stop` idempotent (`job.status !== "running"` guard) and prevented `Clear` credential buttons from silently saving unrelated unsaved edits.

### `v2.7.0` — 2026-12-06 (Modular Clean-Code Architecture, Console Cross-Port CSRF Guard, Honest KPIs & Deep Hardening)
- **Modular Clean-Code Refactoring (Zero God-Files & DRY Consolidation):**
  - Extracted shared `src/utils/` (`fs-utils.ts`, `process-utils.ts`) to eliminate duplicate atomic file writes, canonical realpath logic, and POSIX/Windows process-group termination across `cli.ts`, `config-store.ts`, `security-scan.ts`, `env-orchestrator.ts`, and `runner.ts`.
  - Split `src/cli.ts` (1,180 → 80 lines) into `src/commands/` (`types.ts`, `intake.ts`, `auth-save.ts`, `verify.ts`, `upload.ts`).
  - Split `src/env-orchestrator.ts` (1,025 → 515 lines) into `src/env/` (`port-guard.ts`, `network-audit.ts`) and `src/visual-driver.ts` (930 → 526 lines) into `src/visual/` (`storage-state.ts`, `overlay.ts`, `artifacts.ts`), sharing `buildRuntimeEnvProofLines()` with `src/evidence-uploader.ts`.
  - Split Console backend (`src/console/runner-commands.ts`, `src/console/evidence-store.ts`) and Console UI (`src/console/public/app.js` 1,549 → 44 lines + 5 native ES tab modules under `src/console/public/js/`).
  - Split `tests/all.test.ts` (3,322 lines) into 6 parallel domain test suites (`tests/*.test.ts`) + `tests/helpers.ts` (43 unit/integration tests running ~2.3x faster).
- **Security, Multi-App & Reliability Hardening:**
  - `src/console/server.ts`: Tightened `isAllowedLocalRequest()` to validate `Origin` protocol (`http:`), exact port match against `Host`, reject `Origin: null`, and block `same-site` / `cross-site` mutating requests against cross-port localhost CSRF/RCE.
  - `src/console/runner-commands.ts`: Switched built-in CLI execution from hardcoded `"node"` to `process.execPath`; moved default portal `auth-save` storage out of volatile `/tmp` (`evidenceRoot`) into `os.homedir()` and blocked multi-app portals from overwriting legacy `profile.storageState`.
  - `src/env-orchestrator.ts`: Added pre-spawn `cwd` existence validation and `child.on("error")` handling in `_spawn()` so typoed working directories fail cleanly and tear down already-started Backend processes with zero leaks.
  - `src/visual-driver.ts`: Tracked `visitedOrigins` on all main-frame navigations, handled `about:blank` initial shared-origin portal switches cleanly, and preserved path-routed base paths in `resolveAppRouteUrl()`.
  - `src/pr-intake.ts` & `src/security-scan.ts`: Filtered bot comments & CI badges out of `hasImage` / `hasAc` checks (while preserving `<!-- pr-delivery-evidence:start -->`), tightened `AC_RE`, and exempted `.env.sample` / `.env.template` / `.env.dist` templates.
  - `src/evidence-uploader.ts`, `src/openspec-bridge.ts`, `src/console/evidence-store.ts` & Console UI: Preserved unsaved GitHub PR comment drafts during inline asset upload; marked skipped Backlog files accurately; anchored monorepo `openspec init-local` excludes to git root; excluded Backlog attachments from Visual Evidence Board; fixed `0 / 0 PASS` / aborted status display, `<video>` pause/reset, and bounded terminal DOM at 2,000 lines.
  - `src/usage-log.ts` & `README.md`: Removed hardcoded `stepsAuto = 9` KPI defaults (`N/A` when omitted; zero-baseline runs do not skew time-saved averages) and documented macOS/Linux as the officially supported platforms (`install.ps1` marked experimental).

### `v2.6.6` — 2026-12-06 (Same-Origin Round-Trip Auth Isolation, Windows `CommandLine` Port Guard & `install.ps1` Shim Backup)
- `src/visual-driver.ts`: Scoped `switchApp()` same-origin `addInitScript` hooks by `__pr_delivery_active_app` in `sessionStorage` and deduplicated per `(origin, appId, storageState)` so round-trip switches (`A -> B -> A -> public`) on path-routed portals sharing one origin never leak stale `localStorage` keys or accumulate duplicate hooks.
- `src/env-orchestrator.ts`: Added `isWindowsCommandLineMatchingCwd()` + Windows `Get-CimInstance Win32_Process` `CommandLine` fallback in `strict` mode (recognizing locally started Windows servers from the expected workspace and surfacing a clear Windows hint when blocked).
- `install.ps1`: Preserved pre-existing non-managed `pr-delivery.cmd` shims via timestamped `.bak.<ts>` backup before writing the repo shim.
- `tests/all.test.ts` & `tests/e2e-playwright.mjs`: Added unit + real Chromium E2E tests verifying same-origin `adv -> admin -> adv -> public` isolation (41 unit/integration tests + 3 Playwright E2E tests).

### `v2.6.5` — 2026-12-06 (Windows 8.3 Short-Path Canonicalization Fix Caught by Live Windows CI)
- `src/security-scan.ts` & `src/env-orchestrator.ts`: Switched `canonicalPath()` / `canonicalPathSafe()` to `fs.realpathSync.native()` so Windows 8.3 short paths (e.g. `RUNNER~1` vs `runneradmin` from `git rev-parse --show-toplevel`) resolve to identical canonical paths instead of breaking `path.relative()` on Windows.

### `v2.6.4` — 2026-12-06 (Windows Process-Tree Teardown Fix Caught by Live Windows CI)
- `src/env-orchestrator.ts` & `src/console/runner.ts`: Fixed Windows child-process leak caught by `windows-latest` CI — calling `child.kill("SIGTERM")` on `cmd.exe` shell children killed only `cmd.exe` and orphaned grandchild servers (leaving ports bound and locking directories with `EBUSY`). On `win32`, `teardown()` and `_stopJobInternal()` now always tree-kill via `taskkill /PID <pid> /T /F` so zero ports/processes leak.
- `tests/all.test.ts`: Enabled `inspectPortOwners(bePort)` zero-leak assertion on Windows as well as POSIX.

### `v2.6.3` — 2026-12-06 (Cross-Platform CI Matrix: Linux + Windows `install.ps1` + Real Playwright Multi-App E2E, Refreshed Docs/Assets)
- **Automated Playwright E2E Suite & 3-Job GitHub Actions CI (`.github/workflows/ci.yml`, `tests/e2e-playwright.mjs`):**
  - Promoted real browser E2E coverage into `yarn test:e2e` (`tests/e2e-playwright.mjs`): (1) real 3-server Multi-App verification (`backend` + `advertiser` + `publisher` on ephemeral ports with remapped `localhost` cookies & `localStorage`, `driver.switchApp()` isolation, and 0 leaked PIDs) and (2) live Delivery Console UI smoke test across all 4 tabs (0 console/page errors, 0 horizontal overflow, 0 `AI` text, Discard-edits safety).
  - Upgraded `.github/workflows/ci.yml` to run **3 parallel jobs** on every push/PR: `verify-linux` (`ubuntu-latest`), `verify-windows` (`windows-latest` running all 40 tests including real PowerShell `install.ps1` backup/check/uninstall), and `e2e-playwright` (`ubuntu-latest` with Playwright Chromium).
- **Windows Portability & `install.ps1` Polish:**
  - `install.ps1`: Added `HardLink` fallback before `Copy-Item` when Developer Mode is off for rule files, and reported all `[FAIL]` checks cleanly before exiting `1`.
  - `tests/all.test.ts`: Fixed Windows `cmd.exe` quoting (`node -e "..."`) and POSIX `0600` mode checks, and wired real `install.ps1` backup/check/uninstall execution on `win32`.
- **Documentation & Visual Assets:**
  - Captured fresh redesigned dark-zinc `docs/assets/console-evidence.png` and updated stale `README.md` caption (`Apps & Env`) + `yarn test:e2e` command.

### `v2.6.2` — 2026-12-06 (Audit Pass 3 & 4 + Real 3-Server Multi-App E2E Stress Verification)
- **Port Guard, Process Cleanup & Cross-Platform Safety:**
  - `src/env-orchestrator.ts`: Added `inspectPortOwners(port)` returning ALL unique listening PIDs on POSIX (`lsof`) and Windows (`netstat -ano -p tcp`); updated `replace` mode to terminate all owning listeners and fail with `[BLOCKED]` if the port cannot be reclaimed; wrapped `prepare()` in exception-safe `try/catch` auto-teardown so partial multi-app startup failures never leak Backend/App child processes.
  - `install.ps1`: Fixed Windows PowerShell 5.1 junction removal footgun via `Remove-LinkSafely` (`[System.IO.Directory]::Delete($path, $false)` instead of `Remove-Item -Recurse`) and guarded `Do-Uninstall` to only remove links/shims owned by this repository.
- **Multi-App Auth & Same-Origin Portal Isolation:**
  - `src/visual-driver.ts`: Extended `loadRemappedStorageState()` to also remap loopback cookie domains (`localhost` ↔ `127.0.0.1` ↔ `::1`) so cookies saved on `localhost` work reliably on ephemeral `127.0.0.1:<port>` runs; cleared same-origin `localStorage` and seed markers when switching between path-routed portals sharing one origin (`https://app.example.com/advertiser` → `/admin`).
- **Console Resilience & Live Health Parity:**
  - `src/console/server.ts` & `src/console/public/app.js`: Hardened `POST /api/jobs/run` to return HTTP 400 on unknown `profileId`; made `POST /api/health-check` honor explicit live form `body.beUrl`/`body.feUrl`/`body.apps` over stale saved health URLs; wired `pingHealth()` to pass live dirty form values; protected dirty `Apps & Env` forms from being overwritten when background `auth-save`/`openspec-scaffold` finishes; added `EADDRINUSE` friendly error handler on `startConsoleServer()`, safe SSE closed-socket guard, and resilient `listEvidenceRuns()`.
  - `src/openspec-bridge.ts` & `examples/demo-sandbox.mjs`: Added `10MB` `maxBuffer` + `60s` timeout to `execOpenSpec()`; added `flushOnError()` and `closeAllConnections()` to `demo-sandbox.mjs`.
  - **Verification:** Expanded automated test suite to **40 passing tests**, plus verified with a **real 3-server Multi-App Playwright E2E stress test** (`backend` + `advertiser` + `publisher` on ephemeral ports with remapped cookies/localStorage and 0 leaked PIDs), live Playwright UI smoke test, and `yarn demo`.

### `v2.6.1` — 2026-12-06 (Two-Pass Full-Codebase Audit: Multi-App Auth Remapping, Hardened Port Guard & Strict Console Isolation)
- **Multi-App Auth, `switchApp()` & Ephemeral Port Parity:**
  - `src/visual-driver.ts` & `src/cli.ts`: Added `loadRemappedStorageState()` to automatically remap loopback `origins[].origin` in `*.auth.json` when running under `--port-policy ephemeral` (fixing SPA `localStorage` auth loss on dynamic ports); validated all active apps' `storageState` files upfront in `cmdVerify`; hardened `driver.switchApp()` to initialize `currentAppId` from `apps[0]` (preserving manual login on initial app), always clear cookies on cross-app switches even when the destination app has no `storageState`, deduplicate `addInitScript` injection per `(origin, storageState)` with a once-per-origin `sessionStorage` guard, and fail loudly on missing `storageState`.
  - `src/visual-driver.ts`, `src/evidence-uploader.ts` & `src/console/public/app.js`: Listed ALL verified apps (not only `apps[0]`) in `evidence-table.md`, uploaded PR/Backlog evidence markdown, and the Console Visual Evidence proof strip; added commented `driver.switchApp()` hint to OpenSpec Playwright scaffolding (`src/openspec-parser.ts`).
- **Port Ownership Guard & Process Safety:**
  - `src/env-orchestrator.ts`: Hardened `isCwdMatchingTarget()` to reject filesystem root `/`, `os.homedir()`, and unreadable `null` owner cwds when an explicit `expectedCwd` is set; added `isPidInProcessGroup()` post-spawn verification to catch silent dev-server port shifts; extended `_guardOrPrepareLocalPort()` so occupied ports whose HTTP probe fails (e.g. HTTP 503 or non-HTTP listeners) are still hard-blocked in `strict` mode and reclaimed in `replace` mode; added `$PORT` binding hint on `ephemeral` timeouts.
  - `src/cli.ts`: Enforced strict `--profile <id>` lookup (throws `[BLOCKED]` if unknown), deduplicated `--apps`, allowed `--app id=url` overrides alongside `--apps` (without inheriting stale `healthUrl`), and accelerated non-TTY `auth-save` polling (`350ms` + `framenavigated`).
- **Console Isolation, Atomic Persistence & UI Correctness:**
  - `src/console/config-store.ts`, `src/console/server.ts`, `src/console/runner.ts`: Made `saveConfig()` atomic via temp file (mode `0600`) + `fs.renameSync`; added `{ strict: true }` to `resolveProfileProjectDir()` so selecting an app with a missing `cwd` never silently falls back to another app (surfaced as `missingWorkingDir` in `GET /api/openspec`); routed `pr-intake` to per-app `app.repo`; rejected `visual-verify-run` when all `apps[]` have blank URLs; honored unsaved `body.apps` in `POST /api/health-check`; added `runner.clearEvidenceRunId()` on `DELETE /api/evidence` and `--cleanup`.
  - `src/console/public/app.js`: Fixed critical discard-edits bug when switching workspaces or creating a new workspace (reloads fresh `GET /api/config` before persisting so discarded app mutations never leak to disk); dynamically updated `#run-repo`, `#btn-auth-save` label, and `#badge-port-policy`.
  - `tests/all.test.ts`: Expanded automated test suite to **39 passing tests** + verified with live Playwright UI smoke test (0 console errors, 0 overflow, 0 `AI` branding).

### `v2.6.0` — 2026-12-06 (Multi-App Workspaces, Port Ownership Guard & Ephemeral Isolation, Pro Console Redesign & Full CLI/Console Parity)
- **Multi-App Architecture (`advertiser` + `publisher` + `admin` + `backend`) & Port Conflict Protection:**
  - `src/console/config-store.ts`: Added `FrontendAppConfig` (`apps[]`) registry and `portPolicy` (`strict` | `ephemeral` | `replace`) per workspace profile with full backward compatibility and strict **Wrong-App Guard** (`resolveProfileApp()` never silently falls back to another app's port).
  - `src/env-orchestrator.ts`: Added POSIX `inspectPortOwner()` (`lsof` + `cwd` verification) + `allocateFreePort()` + multi-app `prepare()` & multi-origin `auditNetworkOrigin(feOrigins[])`:
    - `strict` (default): hard-blocks with PID + foreign `cwd` if another branch/sub-agent occupies the target port.
    - `ephemeral`: allocates isolated OS free ports (`PORT`, `STRICT_PORT=true`, rewritten `VITE_API_URL`/`NEXT_PUBLIC_API_URL`/`VERIFY_BACKEND_URL`) so parallel sub-agents never collide.
    - `replace`: explicitly stops foreign port owner before spawning.
  - `src/visual-driver.ts` & `src/cli.ts`: Added `driver.switchApp(appId)` to switch portal URL + per-app `storageState` cookies/localStorage within 1 continuous video recording; added `--apps`, `--app id=url`, `--port-policy`, `--allow-foreign-port`, `--profile`.
- **Console UI/UX Overhaul (Zero "AI" Branding) & Full CLI Parity:**
  - Redesigned `src/console/public/{index.html,styles.css,app.js}` into a clean dark zinc developer control plane (sidebar navigation, live per-app + backend service health rail, multi-app target chips, syntax-colored live terminal output, dedicated `Apps & Env` multi-app registry with `Advertiser`/`Publisher`/`Admin` presets, floating unsaved-changes bar, `Before / After` comparison board, PR Review Thread Reply/Resolve, Backlog Comment/Attachments, Upload `Max MB`/`Headed`, manual `+ Record Run` via `POST /api/logs` + `Copy KPI Summary`).
  - Added separate `feTestCmd`/`beTestCmd` + per-app `testCmd` and automatic test runner detection (`detectProjectTestCommand()` for Yarn/pnpm/npm/Bun, Gradle, Maven, Go, Cargo, pytest, Makefile).
- **Precision Hardening (`P2`) & Cross-Platform:**
  - Filtered static FE asset fetches (`/locales/*.json`, `/@vite/*`, `.svg`/`.css`/`.js`) from `--require-api-calls`; scoped active-profile `ignoreOrigins` to matching target origins; auto-logged elapsed duration on both `PASS`/`FAIL` in `verify --auto-log-task`; skipped `.git/info/exclude` when `openspec/` is already tracked by Git; resolved latest decisive PR review state per reviewer; expanded secret regexes (`GITHUB_TOKEN`, `AUTH_TOKEN`, `DB_PASSWORD`, etc.); added explicit `skippedReason` for >20MB Backlog attachments; added Windows `install.ps1` and expanded test suite to **36 passing tests**.

### `v2.5.3` — 2026-12-06 (Critical Hardening: Safe `--cleanup`, GitHub `.webm` Guard, Non-TTY `auth-save` Protection, Graceful Job Teardown & Untracked Secret Hygiene)
- **Data Safety & Upload Reliability:**
  - `src/evidence-uploader.ts` & `src/cli.ts`: Added `evaluateUploadCleanupSafety()` so `--cleanup` refuses to delete local evidence if any screenshot/video was skipped or unbacked across all upload targets (zero silent media loss); added `filterGitHubUploadableFiles()` so `.webm` videos on machines without system `ffmpeg` are cleanly skipped on GitHub PR upload instead of crashing the entire upload job.
  - `src/visual-driver.ts` & `src/ticket-intake.ts`: Added 60s execution timeouts to `ffmpeg` transcoding/remuxing and increased Backlog attachment upload timeout to 90s for large video files.
- **Auth, Process Lifecycle & Security:**
  - `src/cli.ts`: Hardened non-TTY `auth-save` with baseline state comparison (`isLoginPageUrl` + `hasAuthStateProgressed`) and atomic temp-file writes (`writeFileAtomicSync`, mode `0600`) so closing/canceling a login window (e.g. GitHub `logged_in=no`) never clobbers a valid existing `*.auth.json`.
  - `src/console/runner.ts`, `src/console/server.ts` & `src/env-orchestrator.ts`: Added `stopAllRunningJobsAsync()` + POSIX process-group liveness checks (`process.kill(-pgid, 0)`) so `SIGTERM -> SIGKILL` escalation reliably kills stubborn grandchildren even after `/bin/sh`/`dash` exits on Linux, and `closeServerGracefully()` waits for job teardown before exiting; preserved GHES hostnames on `pr-intake` profile fallback.
  - `src/security-scan.ts`: Checked `FORBIDDEN_FILE_RE` across all non-gitignored candidate files (catching untracked `.env`/`.pem`/`*.auth.json` before `git add .`) and canonicalized git/target paths via `fs.realpathSync` to fix macOS `/var` ↔ `/private/var` relative-path mismatches.
  - `tests/all.test.ts`: Expanded automated test suite to **31 passing tests**.

### `v2.5.2` — 2026-12-06 (Deep Audit Hardening: Secret Redaction, Security-Scan Edge Cases, Rule E4 0-AC Block, Fail-Fast Orchestrator & Console Multi-Repo/Auth Parity)
- **Security & Data Integrity (`P0`):**
  - `src/ticket-intake.ts`: Redacted `apiKey` inside `backlogGetJson()` catch errors (matching upload/comment/download methods).
  - `src/security-scan.ts`: Added `--diff-filter=ACMR` to `scanStagedDiff` so `git rm .env` cleanup commits are never blocked; tightened `FORBIDDEN_FILE_RE` to `\.auth\.json$` to eliminate false positives on `locales/*/auth.json` / `oauth.json`; fixed self-repo subdirectory exclusion via `:(top,exclude)`.
  - `src/visual-driver.ts`: Enforced Rule E4 in `finalize()` by blocking runs with `0` `captureAC()` screenshots by default (opt-out `--allow-zero-ac`); deduplicated `<style id="__ai_verify_style">` on SPA resets; cleaned up orphaned `.webm` on zero-navigation abort.
  - `src/evidence-uploader.ts` & `src/cli.ts`: Fixed GitHub upload polling (`isGitHubAssetUploading` checks `![Uploading ...]()`) so filenames containing `"uploading"` never hang 60s; added fail-fast on GitHub upload errors, `--max-file-mb` override, `SIGINT`/`SIGTERM` browser teardown in `cmdUpload`, and preserved local `evidence-table.md` when no remote URLs were uploaded.
  - `src/console/server.ts`: Attached spawn `error` listener to `POST /api/evidence/open` (prevents unhandled `ENOENT` crash on headless Linux/WSL), optimized `listEvidenceRuns()` to stat/sort/slice top 30 before reading file contents, and aligned `.jpeg`/`.webp`/`.gif` MIME & listing support.
- **Workflow Consistency, Orchestration & Console Completeness (`P1–P2`):**
  - `src/pr-intake.ts`: Queried PR `comments(last: 20)` and top-level `reviews(last: 20)` so `intake --strict` recognizes evidence uploaded as PR comments and surfaces `CHANGES_REQUESTED` review excerpts.
  - `src/env-orchestrator.ts`: Added fail-fast early-exit detection + 2KB stdout/stderr tail diagnostics in `waitForUrl()`, injected `REACT_APP_API_URL`/`NUXT_PUBLIC_API_BASE` in `fullstack-local`, and added Windows `taskkill /T /F` escalation.
  - `src/cli.ts` & `src/console/runner.ts`: Completed `expandHomePath()` (`~/`) coverage across all CLI flags & Console params; improved non-TTY `auth-save` (750ms polling, never overwrites existing state with empty pre-login snapshot); guarded double `done` event emission; added FE/BE repo layer selector, `Save GitHub Auth`, auto-sync of saved auth/scaffold paths into config, `Allow 5xx`, `autoLogTask` UI wiring, and explicit `Fill from Runner` replacing silent cross-posting fallback in Visual Evidence Board.
  - `skills/pr-delivery/SKILL.md`, `docs/workflow-diagram.md`, `tests/all.test.ts`: Standardized `pr-delivery` CLI invocations and expanded automated test suite to **28 passing tests**.

### `v2.5.1` — 2026-12-06 (Patch: Tilde Path Expansion, Console Upload PR Guard, Scoped File Input & GHES Assets)
- `src/console/config-store.ts`, `src/cli.ts`, `src/evidence-uploader.ts`: Added `expandHomePath()` across all `~/` path fields (`githubAuthState`, `storageState`, `evidenceRoot`, `feCwd`, `beCwd`, `verifyScript`, `--out`, `--out-dir`) and emitted explicit `[WARN]` if configured `githubAuthState` is missing.
- `src/console/public/app.js`: Fixed `#upload-pr` fallback so Backlog-only uploads never pass bare `owner/repo` without PR number; added completion toast for `evidence-upload`.
- `src/evidence-uploader.ts`: Scoped GitHub PR `fileInput` directly to `file-attachment:has(#new_comment_field)` and added GHES hostname asset URL extraction.

### `v2.5.0` — 2026-12-06 (Automated Backlog + GitHub PR Evidence Upload & Safe Local Cleanup)
- **Trigger:** Strict enterprise environments often disallow creating new GitHub Org asset repos or public Google Drive shares, yet teams require automated evidence publishing to BOTH Backlog tickets and GitHub PRs with automatic local cleanup.
- **Features:**
  - `src/ticket-intake.ts`: Added `uploadBacklogSpaceAttachment()` (`POST /api/v2/space/attachment` via Node 20+ native `FormData`/`Blob`) and extended `postBacklogComment()` to bind `attachmentId[]`.
  - `src/evidence-uploader.ts` & `src/cli.ts`: Added `pr-delivery upload <evidence-dir> [--ticket <URL|KEY>] [--pr <URL|owner/repo#num>] [--github-auth <github.auth.json>] [--update-pr-body] [--cleanup]`:
    - Uploads `AC-*.png` + `demo.mp4` directly to the Backlog ticket with AC table & cross-linked PR URL.
    - Uploads inline screenshots + video to GitHub PR native `user-attachments` via Playwright (`--github-auth` storageState) or posts cross-linked Backlog evidence table via `gh pr comment` / idempotent `gh pr edit` (`<!-- pr-delivery-evidence:start/end -->`).
    - Safely removes `<evidence-dir>` on `--cleanup` **only** when 100% of upload targets succeed and `isSafeEvidenceDir()` confirms it is a real evidence directory (never repo root/home/cwd).
  - `src/console/`: Added `evidence-upload` runner action, `POST /api/evidence/open`, `DELETE /api/evidence`, `githubAuthState` setting in Realtime Env, and `Upload Backlog / PR` + `Open Folder` + `Delete Local` controls in Visual Evidence Board.

### `v2.4.0` — 2026-12-06 (Global CLI Symlink, Backlog Attachment Download, Console Auth-Save & Graceful SSE Shutdown)
- **Trigger:** Final polish pass addressing remaining edge cases and developer ergonomics (global `pr-delivery` command across repositories, Phase 0 visual inspection of Backlog attachments, Console `auth-save` + SSE shutdown, and non-git security scans).
- **Features & Fixes:**
  - `src/ticket-intake.ts` & `src/cli.ts`: Added `pr-delivery ticket <URL|KEY> --attachments-dir <dir>` (`downloadBacklogAttachments`) with filename path-traversal sanitization, collision dedup, 20MB cap, and redacted error messages; upgraded `cmdAuthSave` to save `0600` files and support non-TTY browser-window-close workflow when triggered from Console UI.
  - `src/console/`: Added `closeServerGracefully()` (`server.closeAllConnections()` + 3s fallback) so `Ctrl+C` exits immediately even with open SSE streams; wired `Save Auth` (`auth-save`) action into Tab 1 + optional `autoLogTask` on `security-scan`/`visual-verify-run`; refined `_updateMilestoneFromLine()` so all 2-step actions smoothly advance milestones.
  - `src/pr-intake.ts` & `src/security-scan.ts`: Expanded `FE_FILE_RE` to `.astro`/`.ejs`/`.hbs`/`.pug`/`public/*.{js,mjs,ts}` and added `truncated.checks` (`statusCheckRollup.contexts.pageInfo.hasNextPage`) to `DATA_TRUNCATED`; enforced `forbiddenFiles` (`.env`, `.pem`, `auth.json`) on non-git directories as well.
  - `install.sh`, `prompts/01..05`, `rules/*`, `README.md`: Auto-linked `~/.local/bin/pr-delivery -> bin/pr-delivery.mjs` (with backup, `--check`, `--uninstall`) and standardized CLI invocations in prompts & rules to `pr-delivery ...`.

### `v2.3.2` — 2026-12-06 (Signal Safety, Prefixed Secret Detection, CLI/Console Parity & Cross-Platform Hardening)
- **Trigger:** Deep end-to-end codebase audit identified signal teardown leaks in `pr-delivery verify`, missed prefixed secret env assignments, broken `openspec validate --json` stdout, `evidenceRoot` mismatch between CLI and Console on macOS, missing `--ignore-origin`/`--allow-failed-ac`/`reply --resolve`, and Console workspace ambiguity.
- **Reliability & Security Fixes:**
  - `src/cli.ts` & `src/visual-driver.ts`: Added `SIGINT`/`SIGTERM` handlers in `cmdVerify` to guarantee `orchestrator.teardown()` kills detached FE/BE process groups; added `driver.flushOnError(context)` for partial diagnostics on mid-run errors; replaced `innerHTML` with Trusted-Types-safe DOM creation in `OVERLAY_INIT_SCRIPT`; synced default `--out-dir` with `config.evidenceRoot`; guarded `openspec validate --json` stdout; validated `--port`; added `--ignore-origin`, `--allow-failed-ac`, `reply --resolve`, and `security --json`.
  - `src/security-scan.ts` & `src/usage-log.ts`: Fixed secret assignment regex to catch prefixed & camelCase secrets (`BACKLOG_API_KEY`, `JWT_SECRET_KEY`, `apiKey: "..."`) with zero false positives on `process.env.*` references; resolved git root cleanly for subdirectory scans; rejected `Infinity` in `validateLogEntry()`; added config fallback & 5s timeout for Slack error webhooks.
  - `src/env-orchestrator.ts`, `src/pr-intake.ts`, `src/ticket-intake.ts`, `src/openspec-parser.ts`, `src/openspec-bridge.ts`: Enforced `http:`/`https:` protocol across all 3 env modes (FE & BE); forced local API env vars in `fullstack-local`; fixed GraphQL `-f owner`/`-f name`, added `DATA_TRUNCATED` gate, surfaced both `UNRESOLVED_THREADS` & `CHANGES_REQUESTED`, and added `resolveReviewThread`; fixed Backlog `minId` boundary & partial child-issue preservation; supported colon/plain OpenSpec step syntax and direct `node` execution of `@fission-ai/openspec/bin/openspec.js` on Windows.
  - `src/console/`: Passed `PR_DELIVERY_CONFIG_FILE` to child jobs; added `SIGTERM -> SIGKILL` escalation in `stopJob`; surfaced active `projectDir` & self-repo archive confirmation warning in Tab 1; added `openspec-scaffold`, `Allow Failed AC (Before)`, `ignoreOrigins`, and per-profile `testCmd`; fixed double `loadEvidence()` race and static stream error guard.

### `v2.3.1` — 2026-12-06 (Full Audit Hardening: Deadlock/Security Fixes, Pagination, CLI Reply/Archive & Console Completeness)
- **Trigger:** End-to-end codebase audit against the 4 Adversarial Review Rules uncovered process pipe deadlock, navigation query-string leak, unredacted webhook URL, HTTP Range edge cases, pagination gaps, and missing Step 4 CLI/Console actions.
- **Reliability & Security Fixes:**
  - `src/env-orchestrator.ts`: Drained spawned `child.stdout` to prevent >64KB dev-server pipe deadlocks; fixed IPv6 `[::1]` detection in `isLocalUrl()`; tightened `auditNetworkOrigin()` to reject wrong local ports in `fullstack-local` and enforce origin integrity in `deployed`; added `SIGTERM -> SIGKILL` escalation in `teardown()`.
  - `src/visual-driver.ts`: Stripped query strings from `navigatedUrls` in `network-proof.json`; prevented `captureAC()` filename overwrites on duplicate `acId` (Before/After); computed `durationSec` before `ffmpeg` transcoding; failed `finalize()` on 5xx server errors (opt-out `--allow-5xx`) and failed AC captures (`passed: false`).
  - `src/console/`: Redacted `webhookUrl` in `GET /api/config` (with blank-PUT preservation + UI Clear buttons for both `backlogApiKey` and `webhookUrl`); fixed HTTP Range `416` handling & stream error guards; preferred `demo.mp4` over `demo.webm`; added `SIGINT`/`SIGTERM` job cleanup; supported BE-only `beCwd` fallback; fixed `+ New Profile` ID collision and `EventSource` `onerror` handling.
  - `src/security-scan.ts`: Used `git ls-files --cached --others --exclude-standard` to respect `.gitignore`; parsed unified diff hunk headers for accurate staged line numbers; stopped excluding `tests/*` on external repositories; added Slack webhook, Stripe live key, and credentialed DB URI rules + 20MB `maxBuffer`.
- **Workflow Completeness & Docs Alignment:**
  - `src/ticket-intake.ts` & `src/pr-intake.ts`: Added Backlog comment pagination (`minId`) and `--comment` posting; added GraphQL PR pagination (`files`, `reviewThreads`), `CI_PENDING` & `CHANGES_REQUESTED` gates, GHES hostname support, thread IDs, and `pr-delivery reply --thread-id`.
  - `src/openspec-bridge.ts` & `src/cli.ts`: Added `pr-delivery openspec archive <changeId>`, `--auto-log-task` failure logging (Branch 3), and Console actions (`ticket-fetch`, `openspec-init-local`, `openspec-archive`, `--require-api-calls` toggle).
  - `install.sh`, `skills/pr-delivery/SKILL.md`, `prompts/01..05`, `README.md`: Added Claude Code global rule install + `yarn`/`dist` checks in `--check`, and aligned all docs/prompts to v2.3.1.

### `v2.3.0` — 2026-12-06 (Strict TypeScript + Yarn Migration, 4 Separate Adversarial Rules & Mandatory Auto-Bootstrapped OpenSpec)
- **Trigger:** Align tooling stack with team TypeScript + Yarn engineering standards, add CI `yarn typecheck` safety, eliminate lockfile drift, and ensure OpenSpec is never silently skipped on `task`/`epic` workflows.
- **Changes:**
  - Migrated entire CLI, Console server, ticket/PR intake, OpenSpec bridge, Visual Driver, and test suite to **strict TypeScript** (`tsconfig.json` `strict: true`, compiled to `dist/` via `yarn build`, checked by `yarn typecheck` on CI).
  - Standardized package management on **Yarn (`yarn.lock`)**, removed `package-lock.json`, and updated GitHub Actions CI (`yarn install --frozen-lockfile`, `yarn typecheck`, `yarn test`, `yarn security`).
  - Split `rules/adversarial-review-rules.md` into **4 distinct rules** (`Rule 1` 100x faster, `Rule 2` Delete half, `Rule 3` Bug → Property test, `Rule 4` Implicit invariants & Counterexamples).
  - Made **OpenSpec (`@fission-ai/openspec`)** a mandatory auto-bootstrapped dependency via `openspec init-local` (hidden in `.git/info/exclude`, zero team impact).

### `v2.2.0` — 2026-12-05 (Mandatory Phase 0 Q&A Gate, 1-Word Shorthand Triggers, Backlog Ticket CLI & Local-Only OpenSpec)
- **Trigger:** Real-world usage revealed repetitive boilerplate prompting across dozens of bugs/tasks/epics, third-party CDN/analytics requests causing false-positive backend origin blocks on live SPAs, and team reluctance to commit `openspec/` dotfiles into shared repositories.
- **Changes:**
  - Added **Mandatory Phase 0 (Strict Read-Only Code Audit & Q&A Clarity Gate)** across all work types (`bug`, `task`, `epic`, `pr`, `qa`) in `skills/pr-delivery/SKILL.md` and `rules/global-triggers.md` (auto-linked by `./install.sh`).
  - Added generic Backlog API v2 client (`src/ticket-intake.mjs` + `pr-delivery ticket <URL|KEY>`) with masked API key storage (`0600`, never returned raw by `GET /api/config`).
  - Added `pr-delivery openspec init-local --project <dir>` (`--tools none` + `<git-common-dir>/info/exclude`) so developers can use OpenSpec privately on team repositories with zero `.gitignore` or PR noise.
  - Fixed `auditNetworkOrigin` in `src/env-orchestrator.mjs` to exclude well-known third-party icon/analytics CDNs while keeping strict backend origin enforcement and `--require-api-calls`.
  - Expanded automated test suite to **13 test suites** covering ticket host validation, secret redaction/preservation, third-party telemetry filtering, and `init-local` clean git status.

### `v2.1.0` — 2026-12-05 (Real `@fission-ai/openspec` Integration + Executive Visual Evidence Board & Vibe-Code 4-Field Settings)
- **Real OpenSpec Integration (`@fission-ai/openspec` v2.3.0 + `src/openspec-bridge.mjs`):**
  - Added `pr-delivery openspec <list | validate | scaffold>` backed by real `openspec validate --strict --json --no-interactive`.
  - Added real `openspec/` workspace (`openspec/changes/visual-evidence-board/`) validated in GitHub Actions CI.
  - Added `/api/openspec` and `Validate --strict` directly in Console Tab 1 alongside a 5-step Vibe-Code workflow guide.
- **Overhauled Visual Evidence Board (`src/visual-driver.mjs`, `src/console/public/`):**
  - Driver now exports `evidence-meta.json` (AC captions, pass/fail status, exact `videoTimeSec` timestamps, and step `cues[]` timeline) and remuxes WebM with Playwright's bundled `ffmpeg` for smooth seeking.
  - Console renders a poster-backed video player + clickable step timeline on the left, and full-width readable AC evidence cards (with description, PASS badge, `▶ Jump 0:05`, and Zoom lightbox) on the right.
- **Vibe-Code Simplified Settings:** Reduced Tab 2 upfront form to 4 essential fields (`Profile Name`, `Mode`, `FE URL`, `BE URL`) with optional power-user fields cleanly collapsed inside `<details>`.

### `v2.0.1` — 2026-12-05 (Process-Group Teardown, Origin Audit Completeness, PR URL Support & `node:util` parseArgs)
- **Fixed zombie process / port leak (`src/env-orchestrator.mjs`, `src/console/runner.mjs`):** Spawned services and jobs in dedicated process groups (`detached: true`) and terminated the full process tree (`process.kill(-pid, 'SIGTERM')`), preventing leaked `vite`/`gradle`/`node` grandchildren from holding ports.
- **Fixed `auditNetworkOrigin()` (`src/env-orchestrator.mjs`, `src/visual-driver.mjs`):** Enforced origin checking in `fe-local-be-dev` mode (in addition to `fullstack-local`) and added `--require-api-calls` flag so zero-API runs fail explicitly when required.
- **Added direct GitHub PR URL support (`src/pr-intake.mjs`, `bin/pr-delivery.mjs`, Console UI):** `pr-delivery intake` and the Console input now accept full PR URLs (`https://github.com/<org>/<repo>/pull/<n>`) directly.
- **Replaced hand-rolled CLI arg parser (`bin/pr-delivery.mjs`):** Switched to Node.js built-in `node:util` `parseArgs` with typed options.
- **Removed silent fallback & fake default URLs (`src/console/`):** Default profile starts clean (`FE: NOT SET` / `BE: NOT SET`) and `security-scan` errors loudly if a configured directory does not exist.
- **Added regression tests (`tests/all.test.mjs`):** Covers process-group grandchild termination, `fe-local-be-dev` origin rejection, zero-API rejection, PR URL parsing, negative arg handling, and explicit missing-dir `400` errors.

### `v2.0.0` — 2026-12-05 (Clean Single-Stack Node.js Architecture & Executive Documentation)
- **Architectural Simplification ("Delete Half"):**
  - Eliminated multi-language fragmentation (removed redundant Python scripts, Bash wrappers, and nested `package.json`) — unified the entire toolchain into a single **Node.js 20+ ESM** codebase (`bin/pr-delivery.mjs` + `src/` + `tests/all.test.mjs`) with zero extra test dependencies and a single `npm test` command.
  - Separated self-test demo harness cleanly out of production CLI into `examples/demo-sandbox.mjs`.
  - Replaced heuristic `+3%` progress bar in `src/console/runner.mjs` with a **deterministic milestone stepper** driven strictly by real `[PHASE]` / `[ENV OK]` / `[CAPTURE]` / exit events.
  - Added visual UI verification screenshots (`docs/assets/*.png`) captured directly from the live Console UI and rewrote `README.md` with clear PM/Manager value framing, Before/After table, inline Mermaid diagram, and real screenshots.

### `v1.6.1` — 2026-12-05 (GitHub Actions CI + Localhost CSRF / DNS-Rebinding Guard)
- **Hardened `dashboard/server.mjs`:** Added `isAllowedLocalRequest()` validating `Host`, `Origin`, and `Sec-Fetch-Site` headers to reject cross-site CSRF and DNS-rebinding requests with HTTP `403`.
- **Added `.github/workflows/ci.yml`:** Automated CI running Python unit/property tests, Node visual-verify & dashboard HTTP/SSE tests, and `./scripts/security-check.sh .` on every push and PR.
- **Expanded `tests/test_dashboard.mjs`:** Added unit & live HTTP CSRF/DNS-rebinding security tests (total suite now **36 passing tests**).

### `v1.6.0` — 2026-12-05 (Zero-Dependency Local Control Console Web UI)
- **Added `dashboard/` (`server.mjs`, `config_store.mjs`, `runner.mjs`, `public/{index.html,styles.css,app.js}`):**
  - Localhost-only (`127.0.0.1:4310`) developer console with hot-reloadable multi-project environment profiles saved outside Git (`~/.pr-delivery-config.json`, `0600` permissions) and live FE/BE HTTP health checks.
  - Real-time SSE job runner with progress tracking, live streaming console logs, and process stop controls for PR Intake, Visual Verify, Security Scan, and Test Suite.
  - Visual Evidence Viewer supporting HTTP Range video playback, native `<dialog>` screenshot lightbox, `network-proof.json` API table, and 1-click copy for `evidence-table.md`.
  - Usage Logs & Metrics dashboard with KPI cards and searchable table backed by `~/.pr-delivery-usage-log.md`.
- **Added `tests/test_dashboard.mjs`:** 5 unit, path-traversal security, and live HTTP/SSE integration tests (total suite now **35 passing tests**).

### `v1.5.0` — 2026-12-05 (Real-Environment Full-Stack Orchestrator, Auth Sessions & API Origin Proof)
- **Trigger:** Self-reviewing `v1.4.0` identified a critical real-world gap: visual verification lacked strict enforcement of live target domains, local FE/BE port orchestration for parallel full-stack work, auth session persistence, and runtime verification that FE actually talks to the intended Backend origin.
- **Added `visual-verify/src/env_orchestrator.mjs`:**
  - Enforces 3 explicit environment modes: `deployed` (direct domain access), `fe-local-be-dev` (FE local port -> deployed Dev BE), and `fullstack-local` (mandatory parallel FE local + BE local health-checked & managed lifecycle).
  - Adds `recommendEnvMode()` deterministic resolver and `auditNetworkOrigin()` guard catching misconfigured FE `.env` pointing to remote Dev BE during local full-stack verification.
- **Upgraded `visual-verify/src/driver.mjs` & `cli.mjs`:**
  - Hard-blocks `page.setContent()` / mock HTML for PR evidence (`navigatedUrls.length === 0`).
  - Records sanitized `network-proof.json` (no query tokens/cookies/PII) and embeds **Runtime Environment Proof** directly into `evidence-table.md`.
  - Adds `auth-save` + `--storage-state` for authenticated staging/dev/local web apps.
  - Replaced static HTML demo with a real two-server `fullstack-local` HTTP FE -> HTTP BE verification test.
  - Repositioned compact `[AC-x] ✓` tag to top-right so it never covers left-aligned form inputs.
- **Updated `rules/openspec-verify-rules.md` (`v1.0.0 → v1.1.0`) & `prompts/05-openspec-visual-verify.md`:** Codified mandatory real-environment topology rules (O4).

### `v1.4.0` — 2026-12-05 (OpenSpec Integration + Playwright Visual Verify Recorder)
- **Added `visual-verify/` Playwright Visual Verification Module:**
  - `visual-verify/src/driver.mjs`: Non-invasive Playwright overlay injecting a smooth SVG mouse cursor, click ripple animations, character-by-character typing (`pressSequentially`), high-contrast bottom step subtitle bar, live DOM `boundingBox()` red highlight frames with compact `[AC-x] ✓` callout tags (refined after visual inspection caught long callout tags overlapping adjacent inputs), `.srt` subtitle export, optional `.mp4` conversion, and automatic PR-ready `evidence-table.md`.
  - `visual-verify/src/openspec_parser.mjs` & `visual-verify/src/cli.mjs`: Parses OpenSpec delta specs (`ADDED`/`MODIFIED`/`REMOVED` + `#### Scenario:` `GIVEN`/`WHEN`/`THEN`), scaffolds runnable Playwright verification scripts (`scaffold`), runs bound scripts (`run`), and ships a self-contained interactive `demo`.
- **Added `rules/openspec-verify-rules.md` & `prompts/05-openspec-visual-verify.md`:** Codifies OpenSpec spec-driven intake and 3-tier Epic/Task/Bug verification standards.
- **Added `tests/test_visual_verify.mjs`:** 6 Node unit & invariant tests (total suite now **25 passing tests** across Python + Node).

### `v1.3.0` — 2026-12-04 (Hardened CLI Scripts + 19 Unit & Property-Based Invariant Tests)
- **Trigger:** Self-auditing the workflow's own scripts against `rules/adversarial-review-rules.md` (Lens 3) uncovered 6 concrete tooling defects (no GraphQL unresolved/resolved thread separation, unreadable bitmap font in `annotate-evidence.py`, unescaped Markdown pipes in `log-run.sh`, hardcoded `/tmp` file in `security-check.sh`, unsafe `rm -rf` in `install.sh`, and zero automated tests).
- **Hardened CLI Tooling:**
  - `scripts/pr_intake.py` + `scripts/pr-intake-check.sh`: Upgraded to GitHub GraphQL `reviewThreads` (`isResolved` / `isOutdated`) + `statusCheckRollup` CI failure detection + `--json` & `--strict` gate exit codes.
  - `scripts/annotate-evidence.py`: Added Retina/HiDPI auto-scaled TrueType fonts, percentage coordinate support (`10%,20%,80%,90%`), strict coordinate validation, and canvas-clamped callout pills.
  - `scripts/log_run.py` + `scripts/log-run.sh`: Added Markdown pipe/newline escaping, strict input validation, and `--summary` metrics aggregation.
  - `scripts/security-check.sh`: Replaced hardcoded temp file with `mktemp` + `trap`, added `--staged` git diff scanning, JWT/Bearer/private key detection.
  - `install.sh`: Safe timestamped backup for existing non-symlink directories + `--check` & `--uninstall`.
- **Added `tests/` (19 tests — Unit + 1,100+ randomized property-based invariant trials):** `test_pr_intake.py`, `test_annotate_evidence.py`, `test_log_run.py`, `test_security_and_install.py`.

### `v1.2.0` — 2026-12-04 (Refined After Large FE PR & BE Bot-Review Audits #1–#3)
- **Trigger:**
  1. Auditing two 25+ file FE PRs (`has_image: false` vs `has_image: true`) showed that requiring one separate screenshot per AC creates unnecessary noise on multi-AC pages, while pure hook/type FE PRs need a clean non-visual exemption to prevent false-positive blocks.
  2. Auditing real BE inline bot review feedback highlighted recurring invariant bugs around no-op third-party sync triggers and BE↔FE enum/limit mismatches.
- **Updated `rules/ac-evidence-rules.md` (`v1.0.0 → v1.2.0`):**
  - Added **E2.1 (Composite Multi-AC Screenshots)** supporting multiple numbered `[AC-x]` callout boxes per screen via `scripts/annotate-evidence.py`.
  - Added **E2.2 (Non-Visual FE Exemption)** requiring explicit `Visual Impact: None` + unit/property test evidence.
  - Linked automated pre-check via `scripts/pr-intake-check.sh`.
- **Updated `rules/adversarial-review-rules.md` (`v1.0.0 → v1.1.0`):**
  - Tightened **Lens 3 (Invariants)** with an explicit *Cross-Stack Enum & No-op Sync Guard*.

### `v1.1.0` — 2026-12-04 (Refined After Live PR Audit Verification #1 & #2)
- **Trigger:** Live audit-only verification runs against real Backend & Frontend PRs exposed two gaps in `v1.0.0`:
  1. `gh pr view` alone missed inline bot review threads (`pulls/<n>/comments`) and outdated/replied threads.
  2. Already-merged PRs returned `mergeable: UNKNOWN` from GitHub API, risking a false-positive Conflict Branch trigger during post-merge audits.
- **Updated `rules/engineering-rules.md` (`v1.0.0 → v1.1.0`):**
  - Added **R1.1 (Inline Thread Completeness):** Mandatory fetch of inline review comments + skip already-resolved/answered threads.
  - Added **R3.1 (PR State Guard):** Evaluate `state` before `mergeable`.
- **Added `scripts/pr-intake-check.sh` & updated `skills/pr-delivery/SKILL.md`:** Automated Step 1 CLI intake helper checking state, conflicts, inline review count, FE file detection, AC presence, and screenshot presence in one command.

### `v1.0.0` — 2026-12-04 (Initial Packaged Baseline)
- **Author:** Dũng Nguyễn (`1004nguyendung`)
- **Added `rules/engineering-rules.md` (R1–R5):**
  - Codified strict audit-before-edit (Checkpoint 1), Fix vs Refute classification to stop blind bot-review loops, scoped diffs & conflict isolation, complete PR finish loop (commit + push + reply), and zero-secret hygiene.
- **Added `rules/adversarial-review-rules.md` (Lenses 1–3):**
  - Codified the 3 adversarial engineering lenses (*100x faster*, *Delete half without breaking anything*, *Bug → property test, implicit invariants & counterexamples*) with explicit safety boundary (`Scoped PR Mode` vs `Deep Audit Mode`).
- **Added `rules/ac-evidence-rules.md` (E1–E4):**
  - Codified mandatory 1-to-1 AC Evidence table for every PR and mandatory annotated screenshots (`[AC-x]` callout boxes) for Frontend PRs as a hard block at Checkpoint 2.
