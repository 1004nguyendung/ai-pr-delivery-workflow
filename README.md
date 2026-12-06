# Quy trình làm việc khép kín của Dev: Từ phân tích yêu cầu đến bàn giao PR

[![CI](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml)

> **Một dòng lệnh ngắn (`bug` · `task` · `epic` · `pr` · `qa`) → Soi mã nguồn chốt Q&A → Khóa đặc tả OpenSpec → Code & tự phản biện 4 luật → Tự quay video & ảnh đóng khung từng AC trên môi trường thật → Bàn giao PR sạch.**

Bộ công cụ đóng gói gọn trên **1 stack duy nhất (Node.js 20+ ESM)** — gồm **CLI thống nhất**, **Giao diện Web điều khiển local (`127.0.0.1:4310`)**, **Bộ quy tắc AI (Skill + Global Rule)** và **OpenSpec (`@fission-ai/openspec`)** — giúp lập trình viên không phải lặp lại prompt dài, chặn hiểu sai yêu cầu ngay từ đầu và bàn giao Pull Request kèm bằng chứng kiểm thử trực quan trên môi trường thật.

---

## 1. Giải quyết bài toán thực tế gì?

| Nỗi đau hằng ngày của Dev / PM / QA | Cơ chế xử lý trong quy trình này | Giá trị nhận được |
| :--- | :--- | :--- |
| Yêu cầu mơ hồ, lao vào code rồi đập đi làm lại | **Phase 0 bắt buộc (Strict Read-Only):** tự kéo ticket Backlog/PR, đối chiếu mã nguồn thật và dừng xuất bảng Q&A (Option A/B + đề xuất mặc định) | Chặn lệch yêu cầu **trước khi viết dòng code đầu tiên** |
| Có hàng trăm bug/task/epic, mỗi lần phải gõ prompt dài | **5 lệnh rút gọn 1 từ** (`bug`, `task`, `epic`, `pr`, `qa`) cài qua Global Rule | Chỉ cần gõ `bug <link>` hoặc `pr <link>` là chạy trọn luồng |
| Lặp 7–10 vòng sửa theo bot review hoặc để lọt lỗi biên | Phân loại **`FIX` vs `REFUTE`** có dẫn chứng `file:line` + **4 Luật tự phản biện** trước khi đẩy code | Giảm vòng lặp review, khóa cứng bug bằng property test |
| Reviewer / PM / QA mở PR giao diện không thấy bằng chứng | **Playwright Visual Verify** trên môi trường thật: tự quay **video có con trỏ + phụ đề**, chụp **ảnh khoanh đỏ `[AC-x] ✓`** và xuất **`network-proof.json`** | PM & QA kiểm chứng bằng mắt trong 30 giây, **cấm dùng HTML giả** |
| Sợ cài OpenSpec làm ảnh hưởng repo chung của cả team | Lệnh **`openspec init-local`** tạo `openspec/` với `--tools none` và ẩn riêng trong `.git/info/exclude` | Dùng kín ở máy cá nhân, **0% đụng `.gitignore`, 0% ảnh hưởng team** |

---

## 2. Nguyên luồng hoạt động (6 giai đoạn + 3 điểm dừng duyệt)

```mermaid
flowchart LR
    IN["Gõ 1 từ + Link<br/>bug · task · epic · pr · qa"] --> P0["Phase 0 (Read-Only)<br/>Kéo Ticket/PR + Soi code thật<br/>+ Rà soát Q&A"]
    P0 -->|Còn điểm mơ hồ| QA["🛑 Dừng Q&A Gate<br/>Xuất bảng Option A/B + Đề xuất"]
    QA -->|Chốt phương án| S1
    P0 -->|Rõ 100%| S1["Bước 1: Khóa đặc tả<br/>OpenSpec propose & validate --strict<br/>(hoặc Root cause / FIX vs REFUTE)"]
    S1 --> CP1{"🛑 Điểm dừng 1<br/>Dev duyệt Plan / Spec"}
    CP1 --> S2["Bước 2: Code / Fix<br/>Đúng phạm vi + Test tái hiện"]
    S2 --> S3["Bước 3: Cổng kiểm chứng<br/>4 Luật phản biện + Video/Ảnh AC thật<br/>+ Security Scan"]
    S3 --> CP2{"🛑 Điểm dừng 2<br/>Dev duyệt Video & AC Board"}
    CP2 --> S4["Bước 4: Push PR, Reply<br/>& OpenSpec Archive"]
    S4 --> S5["Bước 5: Tự ghi Log KPI<br/>(~/.pr-delivery-usage-log.md)"]
```

### 4 Luật tự phản biện bắt buộc trước Điểm dừng 2 (`rules/adversarial-review-rules.md`)
1. **Luật 1 — Nhanh gấp 100 lần:** Soi N+1 query, vòng lặp `O(n²)`, gọi API hoặc render giao diện thừa trong diff.
2. **Luật 2 — Xóa một nửa code thừa:** Cắt biến/hàm chết, bỏ lớp bọc rườm rà không phục vụ AC nào.
3. **Luật 3 — Biến mọi bug thành Property Test:** Mọi lỗi được sửa đều phải có test tái hiện **FAIL trước → PASS sau** và mở rộng sang kiểm thử nhiều tổ hợp biên.
4. **Luật 4 — Tìm bất biến ngầm & săn phản ví dụ:** Liệt kê 2–5 bất biến bắt buộc đúng (`null`, `0`, `-1`, `max`, trùng lặp, đồng bộ enum FE↔BE) và chặn ngay nếu tìm thấy phản ví dụ phá vỡ logic.

### 5 lệnh rút gọn hằng ngày (sau khi chạy `./install.sh`)

| Bạn chỉ gõ đúng từng này | Hệ thống tự động chạy |
| :--- | :--- |
| **`bug <Backlog_URL \| KEY>`** | Phase 0 (Read-Only + Q&A) → Tìm root cause + test tái hiện → Fix → 4 Luật + Visual Verify thật → Điểm dừng 2 → Ship PR |
| **`task <Backlog_URL \| KEY>`** | Phase 0 → **OpenSpec `propose` + `validate --strict`** → Apply `tasks.md` → 4 Luật + Visual Verify → Ship & **OpenSpec `archive`** |
| **`epic <Backlog_URL \| KEY>`** | Phase 0 → Tách Waves / các OpenSpec change độc lập → Từng PR nhỏ → 1 Video E2E tổng nghiệm thu |
| **`pr <GitHub_PR_URL>`** | Phase 0 → `intake` GraphQL → Cô lập xử lý Conflict (nếu có) / Bảng `FIX vs REFUTE` → Fix + Verify → Push & Reply threads |
| **`qa <Backlog_URL \| PR_URL>`** | Chạy **duy nhất Phase 0 (Strict Read-Only)**: đối chiếu code thật, xuất bảng Q&A gửi PM/PO/QA rồi dừng hẳn |

---

## 3. Giao diện & Bằng chứng thực tế

### Giao diện điều khiển Local (`http://127.0.0.1:4310`) — Chạy tác vụ, OpenSpec & Live Log theo Milestone
![Local Control Console — Live Runner & Milestone Stepper](docs/assets/console-runner.png)

### Bảng duyệt Bằng chứng trực quan — Video có con trỏ + Phụ đề + Thẻ AC nhảy giây & Network Proof
![Visual Evidence Output Viewer](docs/assets/console-evidence.png)

### Mẫu ảnh tự động khoanh vùng `[AC-1] ✓` trực tiếp trên giao diện thật
![Auto DOM-Boxed AC Evidence Screenshot](docs/assets/visual-verify-ac.png)

### Cấu hình Môi trường Realtime (4 ô cốt lõi + Backlog API Key lưu `0600` ngoài Git)
![Realtime Environment & Project Profiles](docs/assets/console-env.png)

---

## 4. Cài đặt & Chạy thử trong 3 bước

**Yêu cầu:** Node.js 20+, `git`, `gh` CLI (đã đăng nhập GitHub nếu dùng lệnh `intake`).

```bash
# Bước 1: Tải repo và cài dependency (chỉ playwright-core & @fission-ai/openspec)
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
npm install && npm run setup:video

# Bước 2: Cài AI Skill & Global Rule vào Antigravity CLI / Claude Code (tự backup an toàn)
./install.sh && ./install.sh --check

# Bước 3: Mở giao diện Web điều khiển local (hoặc chạy tự kiểm thử toàn bộ)
npm run console        # Mở http://127.0.0.1:4310
# npm test && npm run demo
```

> **OpenSpec là dependency bắt buộc (tự động khởi tạo kín cho từng repo):**
> Khi bạn chạy `task` hoặc `epic` lần đầu trên bất kỳ repo dự án nào chưa có `openspec/`, quy trình **tự động chạy** `node bin/pr-delivery.mjs openspec init-local --project .` (`--tools none` + ẩn riêng `openspec/` vào `.git/info/exclude`) — vừa bắt buộc giữ chuẩn đặc tả OpenSpec, vừa **không sửa `.gitignore` và không ảnh hưởng team**. Bạn cũng có thể chạy trước bằng tay nếu muốn.

---

## 5. Bảng lệnh CLI thống nhất (`bin/pr-delivery.mjs`)

| Mục đích | Lệnh chạy |
| :--- | :--- |
| Mở giao diện Web điều khiển local | `npm run console` *(hoặc `node bin/pr-delivery.mjs console`)* |
| Kéo nội dung ticket & comment từ Backlog | `node bin/pr-delivery.mjs ticket <BACKLOG_URL \| ISSUE_KEY>` |
| Kiểm tra PR GitHub (GraphQL `reviewThreads` + CI) | `node bin/pr-delivery.mjs intake <PR_URL> --strict` |
| Quản lý OpenSpec (`init-local` / `list` / `validate` / `scaffold`) | `node bin/pr-delivery.mjs openspec <init-local\|list\|validate\|scaffold> [changeId]` |
| Lưu phiên đăng nhập 1 lần cho trang cần login | `node bin/pr-delivery.mjs auth-save --url https://<domain>/login --out /tmp/dev.auth.json` |
| Quay video + chụp ảnh đóng khung `[AC-x]` trên app thật | `node bin/pr-delivery.mjs verify /tmp/verify.mjs --env-mode <mode> --require-api-calls ...` |
| Quét lộ secret / API key / `.env` trước khi commit | `node bin/pr-delivery.mjs security --staged .` |
| Xem thống kê KPI thời gian tiết kiệm & tỷ lệ pass | `node bin/pr-delivery.mjs log --summary` |
| Chạy toàn bộ 13 bộ test tự động | `npm test` |

### 3 chế độ môi trường thật bắt buộc (`--env-mode`)
1. **`deployed`**: Trỏ thẳng vào domain đã deploy (`--url https://<domain>`).
2. **`fe-local-be-dev`**: Chỉ sửa Frontend (BE đã lên Dev) → chạy FE local đúng port trỏ API về BE Dev (`--fe-url http://localhost:5173 --be-url https://<dev-api>`).
3. **`fullstack-local`**: Sửa song song cả FE và BE → chạy **cả FE local và BE local đúng port** (`--fe-url http://localhost:5173 --be-url http://localhost:8080`); hệ thống **chặn cứng** nếu FE gọi nhầm sang server khác (tự loại trừ CDN icon/analytics bên thứ 3).

---

## 6. Cấu trúc thư mục & Bảo mật

```text
ai-pr-delivery-workflow/
├── bin/pr-delivery.mjs         # 1 điểm vào CLI duy nhất
├── src/                        # 100% Node.js ESM (ticket-intake, pr-intake, openspec-bridge,
│   └── console/                #   env-orchestrator, visual-driver, security-scan, Web Console)
├── openspec/                   # Không gian OpenSpec chuẩn (@fission-ai/openspec)
├── skills/pr-delivery/SKILL.md # AI Skill kích hoạt quy trình 6 bước
├── rules/                      # 5 file quy tắc (gồm 4 luật phản biện + global-triggers + CHANGELOG)
├── prompts/                    # 5 mẫu prompt chuẩn theo từng bước
├── docs/                       # Sơ đồ Mermaid, Danh mục tự động hóa 9/10 & ảnh thực tế
├── examples/                   # OpenSpec mẫu & demo sandbox tách biệt hoàn toàn khỏi CLI
└── tests/all.test.mjs          # 13 bộ unit & property tests chạy qua GitHub Actions CI
```

- **Bảo mật mặc định:** Không lưu secret hay config cá nhân vào Git (`~/.pr-delivery-config.json` quyền `0600`, `*.auth.json` bị gitignore); API key Backlog được **che ẩn hoàn toàn** khỏi phản hồi `GET /api/config`; Web Console chỉ bind `127.0.0.1` với lớp bảo vệ **Host / Origin / Sec-Fetch-Site** chống CSRF & DNS rebinding; `network-proof.json` tự xóa sạch token trên query string.
- **Tài liệu chi tiết:** [Sơ đồ luồng & 4 nhánh ngoại lệ](docs/workflow-diagram.md) · [Danh mục tự động hóa 9/10 đầu việc](docs/automation-catalog.md) · [Lịch sử cập nhật quy tắc](rules/CHANGELOG.md).
