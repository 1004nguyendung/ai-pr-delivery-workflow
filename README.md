# AI PR Delivery Workflow

[![CI](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/1004nguyendung/ai-pr-delivery-workflow/actions/workflows/ci.yml)

**Bộ công cụ & quy trình chuẩn hóa vòng đời Pull Request bằng AI** — gồm **AI Skill**, **Unified CLI (Node.js thuần)** và **Local Web Console** giúp developer rút ngắn thời gian xử lý PR, giảm vòng lặp sửa bot review và **tự động sinh bằng chứng kiểm thử (Video quay màn hình có con trỏ chuột + phụ đề + Ảnh khoanh vùng từng AC)** trên môi trường thật trước khi gửi review.

---

## 1. Giải quyết bài toán gì cho Team & PM?

| Vấn đề thực tế trước đây | Giải pháp trong workflow này | Hiệu quả thực tế |
| :--- | :--- | :--- |
| Mất 7–10 vòng sửa đi sửa lại theo comment bot/reviewer | **Triage tự động (`FIX` vs `REFUTE`) + 3 bộ kính soi lỗi trước khi push** (Hiệu năng · Tối giản code · Bất biến & Property Test) | Cắt vòng lặp sửa lỗi xuống còn 1–2 vòng |
| Reviewer / PM / QA mở PR Frontend không thấy bằng chứng giao diện | **Cổng khóa cứng AC Evidence:** tự động quay video có **con trỏ chuột, nhập liệu rõ, phụ đề từng bước** + **ảnh tự khoanh vùng `[AC-x]`** | PM & QA kiểm chứng bằng mắt trong 30 giây |
| Test nhầm môi trường (FE local gọi lộn sang BE dev khi sửa song song BE) | **3 chế độ môi trường thật bắt buộc** (`deployed` · `fe-local-be-dev` · `fullstack-local`) + kiểm chứng `network-proof.json` | Chặn tuyệt đối lỗi gọi sai server & cấm dùng HTML giả |
| Muốn đổi port, URL, xem log phải mở code sửa lệnh tay | **Local Web Console** (`http://127.0.0.1:4310`): đổi cấu hình môi trường realtime, xem tiến độ theo milestone, xem video/ảnh & KPI log | Không cần mở code, người mới clone chạy được sau 3 bước |

---

## 2. Hình ảnh thực tế

### Giao diện Local Control Console — Chạy tác vụ, theo dõi Milestone & Live Log
![Local Control Console — Live Runner & Milestone Stepper](docs/assets/console-runner.png)

### Giao diện xem Bằng chứng trực quan — Video Demo, Ảnh khoanh vùng AC & Network Proof
![Visual Evidence Output Viewer](docs/assets/console-evidence.png)

### Mẫu ảnh Bằng chứng tự động khoanh vùng `[AC-1]` (kèm con trỏ chuột & phụ đề)
![Auto DOM-Boxed AC Evidence Screenshot](docs/assets/visual-verify-ac.png)

### Cài đặt Môi trường & Project Profiles Realtime (lưu ngoài Git, quyền `0600`)
![Realtime Environment & Project Profiles](docs/assets/console-env.png)

---

## 3. Sơ đồ quy trình 5 bước & 2 điểm dừng duyệt (Human-in-the-Loop)

```mermaid
flowchart LR
    S1["1. Intake & Triage<br/>(AI + GraphQL)<br/>Tách AC & FIX/REFUTE"] --> CP1{"🛑 Checkpoint 1<br/>Dev duyệt Plan"}
    CP1 --> S2["2. Implement / Fix<br/>(AI · Scoped Diff)"]
    S2 --> S3["3. Verify Gate<br/>(3 Lenses + Video/Ảnh AC<br/>+ Security Scan)"]
    S3 --> CP2{"🛑 Checkpoint 2<br/>Dev duyệt Evidence"}
    CP2 --> S4["4. Commit, Push<br/>& Reply Threads"]
    S4 --> S5["5. Auto Usage Log<br/>& KPI Metrics"]
```

Chi tiết 4 nhánh xử lý ngoại lệ (thiếu AC, merge conflict, test/security fail, thiếu ảnh FE) xem tại [`docs/workflow-diagram.md`](docs/workflow-diagram.md) và danh mục tự động hóa **9/10 đầu việc lặp (90%)** tại [`docs/automation-catalog.md`](docs/automation-catalog.md).

---

## 4. Cài đặt & Chạy lại trong 3 bước (1 stack duy nhất: Node.js 20+)

```bash
# Bước 1: Clone repo và cài dependency duy nhất (playwright-core)
git clone https://github.com/1004nguyendung/ai-pr-delivery-workflow.git
cd ai-pr-delivery-workflow
npm install && npm run setup:video

# Bước 2: Cài AI Skill vào Antigravity CLI / Claude Code (tự backup nếu đã có folder cũ)
./install.sh && ./install.sh --check

# Bước 3: Mở giao diện Local Control Console (không cần gõ cờ CLI dài)
npm run console
# -> Mở trình duyệt tại http://127.0.0.1:4310
```

---

## 5. Bảng lệnh CLI thống nhất (`bin/pr-delivery.mjs`)

| Mục đích | Lệnh chạy |
| :--- | :--- |
| Mở Web Console (đổi env realtime, xem log/video/ảnh) | `npm run console` *(hoặc `node bin/pr-delivery.mjs console`)* |
| Kiểm tra & validate OpenSpec change (`@fission-ai/openspec`) | `node bin/pr-delivery.mjs openspec list` · `openspec validate [id]` · `openspec scaffold <id> --out <file>` |
| Audit 1 PR GitHub (hỗ trợ dán thẳng URL PR) | `node bin/pr-delivery.mjs intake <PR_URL> --strict` |
| Lưu phiên đăng nhập 1 lần cho domain có login | `node bin/pr-delivery.mjs auth-save --url https://<domain>/login --out /tmp/dev.auth.json` |
| Sinh khung kịch bản verify từ OpenSpec `spec.md` | `node bin/pr-delivery.mjs scaffold <spec.md> --out /tmp/verify.mjs` |
| Chạy quay video + chụp ảnh AC trên môi trường thật | `node bin/pr-delivery.mjs verify /tmp/verify.mjs --env-mode <mode> ...` |
| Quét lộ secret / token / `.env` (trước khi commit/push) | `node bin/pr-delivery.mjs security --staged .` |
| Xem tổng hợp KPI thời gian tiết kiệm & tỷ lệ pass | `node bin/pr-delivery.mjs log --summary` |
| Chạy thử self-test full-stack local (2 HTTP server thật) | `npm run demo` |
| Chạy toàn bộ bộ kiểm thử tự động | `npm test` |

### 3 chế độ môi trường thật bắt buộc cho Visual Verify (`--env-mode`)
1. **`deployed`**: Truy cập trực tiếp domain thật (`--url https://<domain>`).
2. **`fe-local-be-dev`**: Khi Backend đã deploy trên server Dev, chỉ sửa Frontend → chạy FE local đúng port trỏ API về BE Dev (`--fe-url http://localhost:5173 --be-url https://<dev-api>`).
3. **`fullstack-local`**: Khi Task / Epic / Bug sửa **song song cả FE và BE** → bắt buộc chạy **cả BE local và FE local đúng port** (`--fe-url http://localhost:5173 --be-url http://localhost:8080`); hệ thống **chặn ngay** nếu phát hiện FE gọi nhầm sang server Dev từ xa.

---

## 6. Kiến trúc gọn sạch & Bảo mật

```text
ai-pr-delivery-workflow/
├── bin/pr-delivery.mjs         # 1 điểm vào CLI duy nhất
├── src/                        # 100% Node.js ESM (pr-intake, security-scan, usage-log,
│   └── console/                #   env-orchestrator, openspec-parser, visual-driver, Web Console)
├── skills/pr-delivery/SKILL.md # AI Agent Skill gắn vào Antigravity / Claude Code
├── rules/                      # 4 file luật kỹ thuật + CHANGELOG.md có lịch sử version
├── prompts/                    # 5 mẫu prompt chuẩn theo từng bước
├── docs/                       # Sơ đồ Mermaid, Automation Catalog & ảnh chụp thực tế
├── examples/                   # OpenSpec mẫu & demo sandbox tách biệt hoàn toàn khỏi CLI
└── tests/all.test.mjs          # Bộ kiểm thử thống nhất chạy qua GitHub Actions CI
```

* **Bảo mật mặc định:** Không lưu secret hay config cá nhân vào Git (`~/.pr-delivery-config.json` quyền `0600`, `*.auth.json` bị gitignore); Web Console chỉ bind `127.0.0.1` và tích hợp **Host / Origin / Sec-Fetch-Site guard** chặn cross-site CSRF & DNS rebinding; `network-proof.json` tự loại bỏ toàn bộ query token.
