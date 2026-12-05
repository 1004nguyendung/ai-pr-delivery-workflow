# AI PR Delivery Workflow

[![CI](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml)

**Bộ công cụ & quy trình chuẩn hóa vòng đời Bug / Task / Epic / Pull Request bằng AI** — tích hợp **OpenSpec (`@fission-ai/openspec`)**, **Phase 0 Strict Read-Only Q&A Gate**, **5 lệnh gọi 1 từ (`bug` · `task` · `epic` · `pr` · `qa`)**, **Unified CLI (Node.js ESM)** và **Local Web Console** tự động quay bằng chứng kiểm thử (Video có con trỏ chuột + phụ đề + Ảnh khoanh vùng từng AC) trên môi trường thật.

---

## 1. Gõ 1 từ + Link — Không lặp lại Prompt dài

Sau khi chạy `./install.sh`, Global Rule & Skill `pr-delivery` tự kích hoạt trên mọi cuộc hội thoại mới:

| Lệnh ngắn bạn gõ | Hệ thống tự động chạy |
| :--- | :--- |
| **`bug <Backlog_URL \| KEY>`** | **Phase 0 (Read-Only + Q&A Gate)** → Root cause & test tái hiện (FAIL→PASS) → Fix → Visual Verify môi trường thật → Ship PR |
| **`task <Backlog_URL \| KEY>`** | **Phase 0 (Read-Only + Q&A Gate)** → **OpenSpec `propose` + `validate --strict`** → Apply `tasks.md` → 3 Lenses + Visual Verify → Ship & **OpenSpec `archive`** |
| **`epic <Backlog_URL \| KEY>`** | **Phase 0 (Read-Only + Q&A Gate)** → Tách Waves / các **OpenSpec change** độc lập → Chạy từng PR nhỏ → 1 Video E2E tổng nghiệm thu |
| **`pr <GitHub_PR_URL>`** | **Phase 0 (Read-Only + Q&A Gate)** → `intake` GraphQL → Cô lập xử lý Conflict (nếu có) / Bảng `FIX vs REFUTE` → Fix + Verify → Push & Reply toàn bộ threads |
| **`qa <Backlog_URL \| PR_URL>`** | Chạy **duy nhất Phase 0 (Strict Read-Only)**: đối chiếu code thật, xuất bảng Q&A (Option A/B + đề xuất mặc định) gửi PM/PO/QA rồi dừng |

---

## 2. Sơ đồ End-to-End: Phase 0 Q&A Gate + OpenSpec Lifecycle + 2 Checkpoints

```mermaid
flowchart LR
    IN["Gõ 1 từ + Link<br/>bug / task / epic / pr / qa"] --> P0["Phase 0: Strict Read-Only<br/>Kéo ticket/PR + Soi code thật<br/>+ Q&A Clarity Gate"]
    P0 -->|Có điểm mơ hồ| QA["🛑 Dừng xuất bảng Q&A<br/>(Option A/B + Đề xuất)"]
    QA -->|PM/Dev chốt| S1
    P0 -->|Rõ 100%| S1["Step 1: OpenSpec Propose<br/>& validate --strict<br/>(hoặc Triage / Conflict)"]
    S1 --> CP1{"🛑 Checkpoint 1<br/>Dev duyệt Spec/Plan"}
    CP1 --> S2["Step 2: OpenSpec Apply<br/>(Code đúng scope + Test)"]
    S2 --> S3["Step 3: OpenSpec Verify<br/>(3 Lenses + Video/Ảnh AC<br/>+ Security Scan)"]
    S3 --> CP2{"🛑 Checkpoint 2<br/>Dev duyệt Evidence"}
    CP2 --> S4["Step 4: Ship PR, Reply<br/>& OpenSpec Archive"]
    S4 --> S5["Step 5: Auto Usage Log<br/>& KPI Metrics"]
```

### Vòng đời OpenSpec (`@fission-ai/openspec`) gắn trực tiếp vào Workflow
1. **Propose & Lock (`Step 1`):** Tạo `openspec/changes/<change-id>/` (`proposal.md`, `specs/<cap>/spec.md` với kịch bản `WHEN/THEN`, `tasks.md`) và khóa chặt bằng `node bin/pr-delivery.mjs openspec validate <change-id>` (`--strict`). *(Nếu repo đích chưa có `openspec/`, workflow báo rõ trạng thái và gợi ý `npx openspec init`.)*
2. **Apply (`Step 2`):** Code bám sát danh sách `tasks.md`, đánh dấu `[x]` từng đầu việc.
3. **Verify (`Step 3`):** Sinh khung kịch bản Playwright trực tiếp từ `spec.md` bằng `node bin/pr-delivery.mjs openspec scaffold <change-id> --out /tmp/verify.mjs` rồi chạy `pr-delivery verify` trên môi trường thật.
4. **Archive (`Step 4`):** Khi PR hoàn tất, chạy `npx openspec archive <change-id>` để gộp delta spec vào `openspec/specs/`.

---

## 3. Hình ảnh thực tế

### Giao diện Local Control Console — Live Runner, OpenSpec & Milestone Stepper
![Local Control Console — Live Runner & Milestone Stepper](docs/assets/console-runner.png)

### Executive Visual Evidence Board — Video có con trỏ + Phụ đề + Thẻ AC nhảy giây & Network Proof
![Visual Evidence Output Viewer](docs/assets/console-evidence.png)

### Mẫu ảnh Bằng chứng tự động khoanh vùng `[AC-1]` (kèm con trỏ chuột & phụ đề)
![Auto DOM-Boxed AC Evidence Screenshot](docs/assets/visual-verify-ac.png)

### Cài đặt Môi trường Realtime (4 ô cốt lõi + Backlog API Key lưu `0600` ngoài Git)
![Realtime Environment & Project Profiles](docs/assets/console-env.png)

---

## 4. Cài đặt & Chạy lại trong 3 bước (1 stack duy nhất: Node.js 20+)

```bash
# Bước 1: Clone repo và cài dependency (playwright-core + @fission-ai/openspec)
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
npm install && npm run setup:video

# Bước 2: Cài AI Skill & Global Shorthand Rule vào Antigravity CLI / Claude Code
./install.sh && ./install.sh --check

# Bước 3: Mở giao diện Local Control Console
npm run console
# -> Mở trình duyệt tại http://127.0.0.1:4310
```

---

## 5. Bảng lệnh CLI thống nhất (`bin/pr-delivery.mjs`)

| Mục đích | Lệnh chạy |
| :--- | :--- |
| Kéo nội dung ticket & comment từ Backlog | `node bin/pr-delivery.mjs ticket <BACKLOG_URL \| ISSUE_KEY>` |
| Mở Web Console (đổi env realtime, xem log/video/ảnh) | `npm run console` *(hoặc `node bin/pr-delivery.mjs console`)* |
| OpenSpec: init local-only / list / validate `--strict` / scaffold | `node bin/pr-delivery.mjs openspec <init-local\|list\|validate\|scaffold> [changeId]` |
| Audit 1 PR GitHub (GraphQL `reviewThreads` + CI gates) | `node bin/pr-delivery.mjs intake <PR_URL> --strict` |
| Lưu phiên đăng nhập 1 lần cho domain có login | `node bin/pr-delivery.mjs auth-save --url https://<domain>/login --out /tmp/dev.auth.json` |
| Chạy quay video + chụp ảnh AC trên môi trường thật | `node bin/pr-delivery.mjs verify /tmp/verify.mjs --env-mode <mode> --require-api-calls ...` |
| Quét lộ secret / token / `.env` trước khi commit/push | `node bin/pr-delivery.mjs security --staged .` |
| Xem tổng hợp KPI thời gian tiết kiệm & tỷ lệ pass | `node bin/pr-delivery.mjs log --summary` |
| Chạy thử self-test full-stack local (2 HTTP server thật) | `npm run demo` |
| Chạy toàn bộ bộ kiểm thử tự động (13 test suites) | `npm test` |

### 3 chế độ môi trường thật bắt buộc cho Visual Verify (`--env-mode`)
1. **`deployed`**: Truy cập trực tiếp domain thật (`--url https://<domain>`).
2. **`fe-local-be-dev`**: Chỉ sửa FE (hoặc BE đã deploy Dev) → chạy FE local đúng port trỏ API về BE Dev (`--fe-url http://localhost:5173 --be-url https://<dev-api>`).
3. **`fullstack-local`**: Sửa song song cả FE + BE → bắt buộc chạy **cả BE local và FE local đúng port** (`--fe-url http://localhost:5173 --be-url http://localhost:8080`); chặn ngay nếu FE gọi nhầm server khác (tự động loại trừ CDN icon/analytics bên thứ 3).

---

## 6. Kiến trúc gọn sạch & Bảo mật

```text
ai-pr-delivery-workflow/
├── bin/pr-delivery.mjs         # 1 điểm vào CLI duy nhất
├── src/                        # 100% Node.js ESM (ticket-intake, pr-intake, openspec-bridge,
│   └── console/                #   env-orchestrator, visual-driver, security-scan, Web Console)
├── openspec/                   # Không gian OpenSpec thật (config.yaml + changes/)
├── skills/pr-delivery/SKILL.md # AI Agent Skill gắn vào Antigravity / Claude Code
├── rules/                      # Luật kỹ thuật + global-triggers.md (bug/task/epic/pr/qa)
├── prompts/                    # 5 mẫu prompt chuẩn theo từng bước
├── docs/                       # Sơ đồ Mermaid, Automation Catalog & ảnh chụp thực tế
├── examples/                   # OpenSpec mẫu & demo sandbox tách biệt hoàn toàn khỏi CLI
└── tests/all.test.mjs          # Bộ kiểm thử thống nhất chạy qua GitHub Actions CI
```

* **Bảo mật mặc định:** Không lưu secret hay config cá nhân vào Git (`~/.pr-delivery-config.json` quyền `0600`, `*.auth.json` bị gitignore); API key Backlog được **che mask hoàn toàn** khỏi response `GET /api/config`; Web Console chỉ bind `127.0.0.1` với **Host / Origin / Sec-Fetch-Site guard** chặn CSRF & DNS rebinding; `network-proof.json` tự xóa sạch query token.
