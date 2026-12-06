# Quy trình làm việc khép kín của Dev: Từ phân tích yêu cầu đến bàn giao PR

[![CI](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml)

> **Gõ 1 từ (`bug` · `task` · `epic` · `pr` · `qa`) + link → Phase 0 Read-Only soi code & chốt Q&A → OpenSpec `validate --strict` → Code & 4 Adversarial Rules → Playwright Visual Verify trên môi trường thật → Ship PR & Usage Log.**

Bộ công cụ viết bằng **TypeScript strict + Yarn** (Node.js 20+ ESM) — gồm **Unified CLI**, **Local Control Console (`127.0.0.1:4310`)**, **AI Skill + Global Trigger Rule** và **OpenSpec (`@fission-ai/openspec`)** — giúp dev triệt tiêu thao tác lặp, chặn code sai requirement ngay từ đầu và bàn giao PR kèm bằng chứng chạy thật cho PM/QA.

---

## 1. Giải quyết bài toán gì cho Dev / PM / QA?

| Vấn đề thực tế hằng ngày | Giải pháp trong workflow | Hiệu quả mang lại |
| :--- | :--- | :--- |
| Ticket/AC mơ hồ, lao vào code rồi đập đi làm lại | **Phase 0 bắt buộc (Strict Read-Only):** tự fetch Backlog ticket / PR, đối chiếu codebase thật và dừng xuất bảng Q&A (Option A/B + default) | Chặn lệch requirement **trước khi sửa 1 dòng code** |
| Hàng trăm bug/task/epic, mỗi lần phải gõ prompt dài | **5 shorthand triggers 1 từ** (`bug`, `task`, `epic`, `pr`, `qa`) cài qua Global Rule | Chỉ gõ `bug <link>` hoặc `pr <link>` là chạy trọn flow |
| Lặp 7–10 vòng sửa bot review hoặc lọt edge case | Triage **`FIX` vs `REFUTE`** kèm `file:line` + **4 Adversarial Review Rules** trước Checkpoint 2 | Cắt vòng lặp review, khóa bug bằng property test |
| PR Frontend thiếu bằng chứng, PM/QA phải pull về test lại | **Playwright Visual Verify** trên môi trường thật: quay **video có cursor + subtitle**, chụp **ảnh DOM-box `[AC-x] ✓`** và xuất **`network-proof.json`** | PM/QA duyệt trực quan trong 30 giây, **cấm mock HTML** |
| Muốn dùng OpenSpec nhưng sợ làm bẩn repo chung của team | Tự động chạy **`openspec init-local`** (`--tools none` + ẩn trong `.git/info/exclude`) | Dùng kín ở local, **0% đụng `.gitignore`, 0% ảnh hưởng team** |

---

## 2. End-to-End Flow (Phase 0 + 5 Steps + 2 Checkpoints)

```mermaid
flowchart LR
    IN["Gõ 1 từ + Link<br/>bug · task · epic · pr · qa"] --> P0["Phase 0 (Strict Read-Only)<br/>Fetch Ticket/PR + Audit codebase<br/>+ Q&A Clarity Gate"]
    P0 -->|Còn mơ hồ| QA["🛑 Hard Stop: Q&A Table<br/>Option A/B + Recommended Default"]
    QA -->|Chốt Q&A| S1
    P0 -->|Clear| S1["Step 1: OpenSpec & Triage<br/>init-local + validate --strict<br/>(hoặc Root cause / FIX vs REFUTE)"]
    S1 --> CP1{"🛑 Checkpoint 1<br/>Dev duyệt Spec / Plan"}
    CP1 --> S2["Step 2: Apply / Fix<br/>Scoped Diff + Repro Test"]
    S2 --> S3["Step 3: Verify Gate<br/>4 Adversarial Rules + Real-Env Video/AC<br/>+ Security Scan"]
    S3 --> CP2{"🛑 Checkpoint 2<br/>Dev duyệt Video & AC Board"}
    CP2 --> S4["Step 4: Ship PR, Reply<br/>& OpenSpec Archive"]
    S4 --> S5["Step 5: Auto Usage Log<br/>(~/.pr-delivery-usage-log.md)"]
```

### 4 Adversarial Self-Review Rules bắt buộc trước Checkpoint 2 (`rules/adversarial-review-rules.md`)
1. **Rule 1 — Make This 100x Faster:** Soi N+1 query, vòng lặp `O(n²)`, redundant fetch/re-render trên hot path của diff.
2. **Rule 2 — Delete Half:** Cắt dead code, helper trùng lặp, wrapper thừa không phục vụ AC nào.
3. **Rule 3 — Turn Every Bug Into a Property Test:** Mọi bug fix phải có test tái hiện **FAIL trước → PASS sau** và mở rộng kiểm thử nhiều tổ hợp biên/ngẫu nhiên.
4. **Rule 4 — Find Implicit Invariants & Hunt Counterexamples:** Liệt kê 2–5 invariant bắt buộc đúng (`null`, `0`, `-1`, `max`, race condition, đồng bộ enum FE↔BE) và chặn ship nếu tìm ra counterexample.

### 5 lệnh ngắn hằng ngày (tự kích hoạt sau `./install.sh`)

| Bạn chỉ gõ đúng từng này | Workflow tự động chạy |
| :--- | :--- |
| **`bug <Backlog_URL \| KEY>`** | Phase 0 (Read-Only + Q&A) → Root cause + failing repro test → Fix → 4 Rules + Visual Verify → Checkpoint 2 → Ship PR |
| **`task <Backlog_URL \| KEY>`** | Phase 0 → **OpenSpec** (`init-local` → `propose` → `validate --strict`) → Apply `tasks.md` → 4 Rules + Visual Verify → Ship & `archive` |
| **`epic <Backlog_URL \| KEY>`** | Phase 0 → Tách Waves / OpenSpec changes độc lập → Từng PR nhỏ → 1 E2E demo video tổng |
| **`pr <GitHub_PR_URL>`** | Phase 0 → `intake` GraphQL → Cô lập Conflict (nếu có) / Bảng `FIX vs REFUTE` → Fix + Verify → Push & Reply threads |
| **`qa <Backlog_URL \| PR_URL>`** | Chạy **duy nhất Phase 0 (Strict Read-Only)**: đối chiếu codebase thật, xuất bảng Q&A gửi PM/PO/QA rồi dừng hẳn |

---

## 3. Giao diện & Visual Evidence thực tế

### Local Control Console (`http://127.0.0.1:4310`) — Live Runner, OpenSpec & Milestone Stepper
![Local Control Console — Live Runner & Milestone Stepper](docs/assets/console-runner.png)

### Visual Evidence Board — Video có Cursor + Subtitle + AC Cards nhảy giây & Network Proof
![Visual Evidence Output Viewer](docs/assets/console-evidence.png)

### Mẫu ảnh tự động đóng khung `[AC-1] ✓` trực tiếp trên UI thật
![Auto DOM-Boxed AC Evidence Screenshot](docs/assets/visual-verify-ac.png)

### Apps & Env — Multi-App Registry, Backend & Port Conflict Policy (lưu `0600` ngoài Git, che mask)
![Apps & Environments — Multi-App Registry & Port Conflict Policy](docs/assets/console-env.png)

---

## 4. Cài đặt (1 lần duy nhất) & Hướng dẫn Step-by-Step cho Dev Member mới

**Yêu cầu:** **macOS / Linux** *(Windows hiện chưa được hỗ trợ chính thức — `install.ps1` ở mức experimental)*, Node.js `>= 20`, Yarn `1.x` (hoặc Corepack), `git`, `gh` CLI (đã `gh auth login`). *(Khuyên cài thêm system `ffmpeg` — ví dụ `brew install ffmpeg` / `apt install ffmpeg` — để xuất video `.mp4` tương thích upload trực tiếp lên GitHub PR; nếu không có sẽ fallback `.webm` chỉ phù hợp xem local/Backlog.)*

### Bước A — Cài đặt 1 lần ở máy cá nhân (macOS / Linux)
```bash
# 1. Clone 1 lần vào thư mục tổng chứa các project (ví dụ ~/workspace/)
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
yarn install && yarn setup:video

# 2. Link AI Skill, Global Trigger Rule & lệnh global `pr-delivery` (tự backup an toàn)
./install.sh && ./install.sh --check
# (Lưu ý: Windows chưa được hỗ trợ chính thức cho team production; install.ps1 chỉ ở mức thử nghiệm.)

# (Nếu `pr-delivery` chưa có trong PATH, thêm ~/.local/bin vào PATH trong ~/.zshrc hoặc ~/.bashrc)
export PATH="$HOME/.local/bin:$PATH"

# 3. Tự kiểm tra môi trường: typecheck + 45 tests + OpenSpec + security scan
yarn typecheck && yarn test && yarn security
```

### Bước B — Cấu hình 1 lần trên Local Control Console
```bash
yarn console   # Mở http://127.0.0.1:4310
```
> Ngay đầu tab **Workspace** có sẵn thẻ **Quick Start & Daily Chat Commands** tự kiểm tra trạng thái thật trên máy (đã `./install.sh` chưa, đã điền App/BE & Backlog API key chưa, đã chạy thử `Full-Stack Demo` chưa) và tự tạo sẵn lệnh chat để copy. Chỉ cần hoàn tất 4 dấu ✓ xanh:

1. Qua tab **Apps & Env**:
   - **Dự án 1 Frontend:** điền Primary Frontend URL + Working Directory + Backend URL.
   - **Hệ thống nhiều App (vd `advertiser`, `publisher`, `admin` dùng chung BE):** bấm các nút preset **`+ Advertiser`**, **`+ Publisher`**, **`+ Admin`** (hoặc `+ Custom App`) và điền URL/Port, Working Directory, Start Command (`$PORT`), Test Command cho từng app — mỗi app có `storageState` (role đăng nhập) riêng biệt!
   - Chọn **Port Conflict Policy:**
     - `strict` *(mặc định)*: kiểm tra chính chủ PID/thư mục của port — **chặn cứng** nếu branch/sub-agent khác đang chiếm port (không bao giờ verify nhầm code branch khác).
     - `ephemeral`: tự cấp port trống riêng cho từng sub-agent chạy song song (0% đụng port giữa các worktree).
     - `replace`: chủ động dừng process cũ chiếm port trước khi spawn mới.
   - Điền **Backlog Space Host** & **Backlog API Key** (lưu mode `0600`, che mask), bấm **Save Changes** → bấm **Ping** ở thanh bên trái để kiểm tra từng app + Backend đang **UP**.
2. *(Nếu app hoặc GitHub PR cần đăng nhập)* Bấm **Save Auth** ngay trên từng card app (`advertiser` / `publisher` / `admin`) và **Save GitHub Auth** trên tab **Workspace** để lưu session đăng nhập riêng cho từng portal.
3. Bấm **Run Full-Stack Demo** (~12s) → bấm **Open Visual Board** để xác nhận máy quay được video + ảnh `[AC-x]` + `network-proof.json`.

### Bước C — Quy trình từng bước khi Dev Member làm 1 Task hoặc 1 Bug thật
> **Gõ lệnh ở đâu?** Mở **thư mục repo dự án của bạn** (vd `cd ~/workspace/advertiser-fe`) rồi mở **khung chat Antigravity CLI (`agy`) hoặc Claude Code (`claude`)** — **KHÔNG** gõ `task` / `bug` trực tiếp vào terminal bash/zsh! (Có thể tạo & copy nhanh lệnh ngay trong khung **Quick Start & Daily Chat Commands** trên Console.)

1. **Khởi động bằng 1 từ + link trong khung chat (Phase 0 — Strict Read-Only):**
   - Làm Task: gõ **`task https://<space>.backlog.com/view/PROJ-123`** (hoặc `task PROJ-123`).
   - Fix Bug: gõ **`bug https://<space>.backlog.com/view/PROJ-456`** (hoặc chỉ muốn soi Q&A trước: **`qa PROJ-123`**).
   - AI tự gọi `pr-delivery ticket` đọc ticket + comment + attachments, đối chiếu codebase thật (`file:line`), **tuyệt đối chưa sửa code**. Nếu yêu cầu mơ hồ hoặc mâu thuẫn code → AI dừng xuất **Bảng Q&A (Option A/B + Default)** để bạn gửi PM/QA hoặc chốt `"chốt theo đề xuất"`.
2. **Duyệt kế hoạch tại 🛑 Checkpoint 1 (Step 1):**
   - **Với `task`:** AI tự bootstrap `openspec/` kín ở local (`pr-delivery openspec init-local`, ẩn trong `.git/info/exclude`, không đụng `.gitignore`), tạo `proposal.md` + `specs/**/spec.md` + `tasks.md` và pass `openspec validate --strict`.
   - **Với `bug`:** AI chỉ rõ root cause (`file:line`), danh sách file cần sửa, kế hoạch viết test tái hiện lỗi (FAIL trước → PASS sau) và môi trường chạy thật (`--env-mode`).
   - Bạn kiểm tra scope và phản hồi **Approve** để AI bắt đầu code.
3. **Code trong phạm vi đã duyệt (Step 2):**
   - AI tạo branch riêng (không commit thẳng `main`/`develop`), implement theo `tasks.md` (hoặc viết test repro FAIL → fix → PASS cho `bug`).
4. **Tự kiểm tra 4 Rules + Quay Visual Evidence thật (Step 3):**
   - Chạy `typecheck` / `lint` / `test` (hoặc bấm **Run Tests** trên Console — tự detect test runner theo FE/BE repo).
   - AI tự rà diff theo **4 Adversarial Review Rules** (100x faster, Delete half, Bug → Property Test, Implicit Invariants).
   - **Với FE/Fullstack:** AI scaffold từ OpenSpec (`pr-delivery openspec scaffold`) → bind locator thật → chạy `pr-delivery verify` quay video + chụp ảnh đóng khung `[AC-x] ✓` + `network-proof.json`. *(Với Bug Fix, có thể quay 1 lượt **Before** với `--allow-failed-ac` và 1 lượt **After**, rồi dùng dropdown **Compare (Before/After)** trên tab Visual Evidence Board để đối chiếu trực tiếp.)*
   - Chạy `pr-delivery security --staged .` chặn rò rỉ secret / `.env` / `*.auth.json`.
5. **Duyệt bằng chứng tại 🛑 Checkpoint 2:**
   - Mở Local Console (`http://127.0.0.1:4310`) → tab **Visual Evidence Board** xem lại video, timeline, ảnh `[AC-x]`, bảng API thật (`network-proof.json`) và commit message. Gõ **`Ship`** khi đạt yêu cầu.
6. **Ship PR, Upload Evidence, Reply & Archive (Step 4–5):**
   - AI commit (Conventional Commits), push branch, tạo/cập nhật PR.
   - Chạy `pr-delivery upload <evidence-dir> --ticket PROJ-123 --pr <PR_URL> --update-pr-body --cleanup` (hoặc bấm **Upload Backlog / PR** trên Console): tự đính kèm ảnh/video lên Backlog + chèn bảng AC kèm media inline vào PR, và chỉ xóa thư mục local khi 100% media đã được backup an toàn.
   - Reply/resolve review threads (`pr-delivery reply` hoặc form Reply trong Console), archive OpenSpec (`pr-delivery openspec archive <change-id>`), và ghi Usage Log (`pr-delivery log` hoặc tab **Usage Logs & Metrics**).

> **OpenSpec local-only (0% ảnh hưởng team):** Nếu repo chưa có `openspec/`, `openspec init-local` tự ẩn qua `.git/info/exclude`; nếu team **đã track sẵn `openspec/` trong Git**, lệnh sẽ tự nhận diện và **không** thêm vào `.git/info/exclude`.

---

## 5. Bảng lệnh CLI (`bin/pr-delivery.mjs`) & Scripts

| Mục đích | Lệnh chạy |
| :--- | :--- |
| Mở Local Control Console (`127.0.0.1:4310`) | `yarn console` *(hoặc `node bin/pr-delivery.mjs console`)* |
| Typecheck strict & build TypeScript (`src/` → `dist/`) | `yarn typecheck` · `yarn build` |
| Chạy toàn bộ 45 bộ test tự động | `yarn test` |
| Chạy Real Playwright E2E (3-server Multi-App + Console UI) | `yarn test:e2e` |
| Chạy self-test full-stack local (2 HTTP server thật) | `yarn demo` |
| Fetch / tải attachments / comment Backlog ticket | `pr-delivery ticket <BACKLOG_URL \| ISSUE_KEY> [--attachments-dir <dir>] [--comment "<text>"]` |
| Audit GitHub PR (GraphQL `reviewThreads` + CI gates) | `pr-delivery intake <PR_URL> --strict` |
| Reply (& tùy chọn resolve) review thread trên GitHub PR | `pr-delivery reply --thread-id <PRRT_...> --body "<reply>" [--resolve]` |
| OpenSpec (`init-local` / `list` / `validate` / `scaffold` / `archive`) | `pr-delivery openspec <init-local\|list\|validate\|scaffold\|archive> [changeId]` |
| Quay Visual Verify (multi-app + port guard + video/AC + `network-proof.json`) | `pr-delivery verify /tmp/verify.mjs --env-mode <mode> [--apps advertiser,admin] [--port-policy strict\|ephemeral] --require-api-calls` |
| Upload tự động Evidence lên Backlog + GitHub PR (& tự dọn local an toàn) | `pr-delivery upload <evidence-dir> --ticket <KEY> --pr <PR_URL> [--github-auth ~/.pr-delivery-github.auth.json] [--max-file-mb <n>] [--update-pr-body] [--cleanup]` |
| Security scan chặn secret / `.env` trước khi commit | `pr-delivery security --staged [--json] .` |
| Xem tổng hợp KPI từ Usage Log | `pr-delivery log --summary` |

### 3 chế độ môi trường thật bắt buộc (`--env-mode`)
1. **`deployed`**: Truy cập trực tiếp domain đã deploy (`--url https://<domain>`, kèm `--be-url https://<api-domain>` nếu API nằm khác subdomain).
2. **`fe-local-be-dev`**: Chỉ sửa FE (hoặc BE đã lên Dev) → chạy FE local đúng port trỏ API về BE Dev (`--fe-url http://localhost:5173 --be-url https://<dev-api>`).
3. **`fullstack-local`**: Sửa song song FE + BE → chạy **cả FE local và BE local đúng port** (`--fe-url http://localhost:5173 --be-url http://localhost:8080`); chặn cứng nếu FE gọi nhầm server khác (tự loại trừ CDN icon/analytics bên thứ 3).

---

## 6. Cấu trúc thư mục & Bảo mật

```text
ai-pr-delivery-workflow/
├── bin/pr-delivery.mjs         # Thin CLI entrypoint -> dist/src/cli.js
├── src/                        # 100% strict TypeScript (cli, ticket-intake, pr-intake,
│   └── console/                #   openspec-bridge, env-orchestrator, visual-driver, Web Console)
├── openspec/                   # Real OpenSpec workspace (@fission-ai/openspec)
├── skills/pr-delivery/SKILL.md # AI Skill (Phase 0 + 5 Steps + 2 Checkpoints)
├── rules/                      # 5 rule files (4 Adversarial Rules, global-triggers, CHANGELOG)
├── prompts/                    # 5 prompt templates theo từng bước
├── docs/                       # Mermaid diagram, Automation Catalog (9/10) & screenshots
├── examples/                   # OpenSpec sample & isolated full-stack demo sandbox
├── tests/*.test.ts             # 45 typed unit & property-based tests + Playwright E2E (GitHub Actions CI)
├── install.sh / install.ps1    # Safe installers for macOS/Linux & Windows PowerShell
└── tsconfig.json / yarn.lock   # Strict TypeScript config & deterministic Yarn lockfile
```

- **Security by default:** Không lưu secret/config cá nhân vào Git (`~/.pr-delivery-config.json` mode `0600`, `*.auth.json` gitignored); cả Backlog API key và Slack Webhook URL đều được **redact hoàn toàn** khỏi `GET /api/config`; Web Console chỉ bind `127.0.0.1` với **Host / Origin / Sec-Fetch-Site guard** chống CSRF & DNS rebinding; `network-proof.json` tự strip query string khỏi cả `apiCalls` và `navigatedUrls`.
- **Tài liệu chi tiết:** [Workflow Diagram & 4 Exception Branches](docs/workflow-diagram.md) · [Automation Catalog (9/10)](docs/automation-catalog.md) · [Rules Changelog](rules/CHANGELOG.md).
