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

### Realtime Env Settings (4 ô cốt lõi + Backlog API Key lưu `0600` ngoài Git, che mask)
![Realtime Environment & Project Profiles](docs/assets/console-env.png)

---

## 4. Cài đặt (1 lần ở folder tổng) & Bắt đầu dùng ngay

**Yêu cầu:** Node.js `>= 20`, Yarn `1.x` (hoặc Corepack), `git`, `gh` CLI (đã `gh auth login`).

```bash
# Bước 1: Clone 1 lần vào folder tổng chứa các project (ví dụ ~/workspace/)
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
yarn install && yarn setup:video

# Bước 2: Link AI Skill, Global Trigger Rule & CLI `pr-delivery` vào ~/.local/bin (tự backup an toàn)
./install.sh && ./install.sh --check

# Bước 3: Kiểm tra typecheck + 31 tests + security scan
yarn typecheck && yarn test && yarn security
```

### Sau khi chạy `./install.sh` xong thì làm gì tiếp?
1. **Bật Local Console để cấu hình 1 lần:**
   ```bash
   yarn console   # Mở http://127.0.0.1:4310 -> tab Realtime Env điền FE URL, BE URL & Backlog API Key -> bấm Save & Ping FE/BE
   ```
2. *(Nếu app cần login khi quay Visual Verify)* Lưu session 1 lần:
   ```bash
   node bin/pr-delivery.mjs auth-save --url http://localhost:5173/auth/login --out /tmp/app.auth.json
   ```
3. **Vào việc thật trên bất kỳ repo project nào** (`frontend-repo`, `backend-repo`, ...): mở chat AI mới và gõ thẳng **`bug <Backlog_URL>`**, **`task <Backlog_URL>`**, **`pr <GitHub_PR_URL>`** hoặc **`qa <Backlog_URL>`**.

> **OpenSpec là dependency bắt buộc (auto-bootstrap kín cho từng repo):**
> Khi chạy `task` hoặc `epic` lần đầu trên một repo chưa có `openspec/`, workflow tự chạy `node bin/pr-delivery.mjs openspec init-local --project .` (`--tools none` + tự thêm `openspec/` vào `.git/info/exclude`) — đảm bảo giữ chuẩn OpenSpec mà **không sửa `.gitignore` và không ảnh hưởng team**.

---

## 5. Bảng lệnh CLI (`bin/pr-delivery.mjs`) & Scripts

| Mục đích | Lệnh chạy |
| :--- | :--- |
| Mở Local Control Console (`127.0.0.1:4310`) | `yarn console` *(hoặc `node bin/pr-delivery.mjs console`)* |
| Typecheck strict & build TypeScript (`src/` → `dist/`) | `yarn typecheck` · `yarn build` |
| Chạy toàn bộ 31 bộ test tự động | `yarn test` |
| Chạy self-test full-stack local (2 HTTP server thật) | `yarn demo` |
| Fetch / tải attachments / comment Backlog ticket | `pr-delivery ticket <BACKLOG_URL \| ISSUE_KEY> [--attachments-dir <dir>] [--comment "<text>"]` |
| Audit GitHub PR (GraphQL `reviewThreads` + CI gates) | `pr-delivery intake <PR_URL> --strict` |
| Reply (& tùy chọn resolve) review thread trên GitHub PR | `pr-delivery reply --thread-id <PRRT_...> --body "<reply>" [--resolve]` |
| OpenSpec (`init-local` / `list` / `validate` / `scaffold` / `archive`) | `pr-delivery openspec <init-local\|list\|validate\|scaffold\|archive> [changeId]` |
| Quay Visual Verify (video + ảnh `[AC-x]` + `network-proof.json`) | `pr-delivery verify /tmp/verify.mjs --env-mode <mode> --require-api-calls [--ignore-origin ...] [--allow-failed-ac]` |
| Upload tự động Evidence lên Backlog + GitHub PR (& tự dọn local) | `pr-delivery upload <evidence-dir> --ticket <KEY> --pr <PR_URL> [--github-auth ~/.pr-delivery-github.auth.json] [--update-pr-body] [--cleanup]` |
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
├── tests/all.test.ts           # 31 typed unit & property-based tests (GitHub Actions CI)
└── tsconfig.json / yarn.lock   # Strict TypeScript config & deterministic Yarn lockfile
```

- **Security by default:** Không lưu secret/config cá nhân vào Git (`~/.pr-delivery-config.json` mode `0600`, `*.auth.json` gitignored); cả Backlog API key và Slack Webhook URL đều được **redact hoàn toàn** khỏi `GET /api/config`; Web Console chỉ bind `127.0.0.1` với **Host / Origin / Sec-Fetch-Site guard** chống CSRF & DNS rebinding; `network-proof.json` tự strip query string khỏi cả `apiCalls` và `navigatedUrls`.
- **Tài liệu chi tiết:** [Workflow Diagram & 4 Exception Branches](docs/workflow-diagram.md) · [Automation Catalog (9/10)](docs/automation-catalog.md) · [Rules Changelog](rules/CHANGELOG.md).
