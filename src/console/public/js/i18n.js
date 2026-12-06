/**
 * Lightweight client-side EN / VI localization for Delivery Console.
 * Zero external dependencies; preserves default English text in static HTML.
 */

const EN_STRINGS = {
  "nav.runner": "Workspace",
  "nav.env": "Apps & Env",
  "nav.evidence": "Visual Evidence",
  "nav.logs": "Delivery Metrics",
  "sidebar.workspace": "Workspace",
  "sidebar.liveServices": "Live Services",
  "sidebar.ping": "Ping",
  "sidebar.langLabel": "Language",
  "runner.title": "Workspace Runner",
  "runner.sub": "Run OpenSpec, Ticket/PR intake, multi-app visual verification, security scans, and tests.",
  "onb.heading": "Quick Start & Daily Chat Commands",
  "onb.recheck": "Re-check",
  "onb.checklistCaption": "One-Time Setup Checklist",
  "onb.dailyCaption": "Daily Work: Where & How to Start a Task / Bug / PR",
  "onb.wherePrefix": "Where to type:",
  "onb.whereBody": "Open your project repository in Antigravity (agy) or Claude Code (claude) chat (do not type task/bug into raw bash/zsh).",
  "onb.copyCmd": "Copy Command",
  "onb.loop1": "Paste the command in chat -> review Phase 0 code audit & Q&A table.",
  "onb.loop2": "Reply Approve at Checkpoint 1 to start scoped implementation.",
  "onb.loop3": "Inspect recorded video & AC proofs in Visual Evidence tab here.",
  "onb.loop4": "Reply Ship at Checkpoint 2 to push PR & publish evidence.",
  "onb.allReadySub": "All setup checks passed. Expand anytime to build daily chat commands.",
  "onb.pendingSub": "Complete the remaining setup items below once, then run daily commands in Antigravity / Claude Code chat.",
  "onb.step1Title": "1. Link Global Trigger Rules & CLI",
  "onb.step2Title": "2. Configure Project Apps & Backend",
  "onb.step3Title": "3. Connect Backlog Credentials",
  "onb.step4Title": "4. Verify Machine & Optional Login Sessions",
  "onb.btnCopyInstall": "Copy Install Cmd",
  "onb.btnOpenEnv": "Open Apps & Env",
  "onb.btnEditEnv": "Edit Apps & Env",
  "onb.btnSetBacklog": "Set Backlog Key",
  "onb.btnManageKey": "Manage Key",
  "onb.btnRunDemo": "Run Full-Stack Demo",
  "onb.btnSaveAppAuth": "Save App Auth",
  "onb.btnSaveGhAuth": "Save GitHub Auth",
  "env.title": "Apps & Environments",
  "env.sub": "Paste your project folder once to auto-detect portals, ports & commands. Stored outside Git (mode 0600).",
  "env.newWorkspace": "+ New Workspace",
  "env.delete": "Delete",
  "env.save": "Save Changes",
  "env.detectTitle": "1. Auto-Detect From Project Folder",
  "env.detectSub": "Paste your local repository path (monorepo or single app) to auto-fill portals, ports, commands, GitHub repo, and public API URL.",
  "env.detectBtn": "Auto-Detect Project",
  "env.appsTitle": "2. Frontend Apps",
  "env.appsSub": "Only App Name, URL (with port), and Folder are needed. Start/Test commands, Health URL & login session files are auto-managed.",
  "env.backendTitle": "3. Backend & Environment",
  "env.backendSub": "Select whether your frontend talks to a deployed Dev/Staging backend or a local backend.",
  "env.backlogTitle": "4. Backlog Connection",
  "env.backlogSub": "Required once so ticket links (task / bug / qa) fetch full descriptions, comments, and attachments automatically.",
  "env.advApps": "Advanced overrides (Start cmd, Test cmd, Health URL, Login file, Repo)",
  "env.advEnv": "Advanced Environment, Repo & Port Policy",
  "env.advStorage": "Optional Alerts, GitHub Login & Storage Paths",
  "env.wsName": "Workspace Name",
  "env.envMode": "Backend Mode",
  "env.beUrl": "Backend API URL",
  "env.beCwd": "Backend Folder",
  "env.beCmd": "Backend Start Command",
  "env.bkHost": "Backlog Space Host",
  "env.bkKey": "Backlog API Key (saved locally, mode 0600)",
  "env.appName": "App Name",
  "env.appUrl": "Frontend URL (with port)",
  "env.appFolder": "App Folder",
  "env.appLogin": "Login",
  "env.appRemove": "Remove",
  "env.unsaved": "You have unsaved workspace changes.",
  "env.discard": "Discard",
  "evidence.title": "Visual Evidence",
  "evidence.sub": "Recorded walkthrough videos, DOM-boxed AC proofs, Before/After diffs, and live API origin logs.",
  "logs.title": "Delivery Metrics",
  "logs.sub": "Track recorded runs, pass rates, and time saved across tickets.",
};

const VI_STRINGS = {
  "nav.runner": "Bảng điều khiển",
  "nav.env": "Cài đặt dự án",
  "nav.evidence": "Video & Ảnh AC",
  "nav.logs": "Thống kê",
  "sidebar.workspace": "Dự án đang chọn",
  "sidebar.liveServices": "Trạng thái Server",
  "sidebar.ping": "Kiểm tra",
  "sidebar.langLabel": "Ngôn ngữ",
  "runner.title": "Bảng điều khiển dự án",
  "runner.sub": "Chạy nhanh OpenSpec, lấy ticket Backlog, kiểm tra PR, quay video xác minh giao diện, quét bảo mật và chạy test.",
  "onb.heading": "Hướng dẫn nhanh & Tạo lệnh chat hằng ngày",
  "onb.recheck": "Kiểm tra lại",
  "onb.checklistCaption": "Checklist cài đặt 1 lần duy nhất",
  "onb.dailyCaption": "Làm việc hằng ngày: Gõ lệnh ở đâu & như thế nào?",
  "onb.wherePrefix": "Gõ ở đâu:",
  "onb.whereBody": "Mở thư mục repo dự án trong khung chat Antigravity (agy) hoặc Claude Code (claude) (KHÔNG gõ task/bug trực tiếp vào bash/zsh).",
  "onb.copyCmd": "Sao chép lệnh",
  "onb.loop1": "Dán lệnh vào khung chat -> xem kết quả đọc code Phase 0 & bảng câu hỏi Q&A.",
  "onb.loop2": "Trả lời Đồng ý (Approve) ở Checkpoint 1 để bắt đầu sửa code đúng phạm vi.",
  "onb.loop3": "Xem lại video quay màn hình & ảnh chụp từng AC ở tab Video & Ảnh AC.",
  "onb.loop4": "Trả lời Ship ở Checkpoint 2 để đẩy PR và gửi bằng chứng lên Backlog/GitHub.",
  "onb.allReadySub": "Đã cài đặt xong toàn bộ 4/4 bước. Mở ra bất cứ lúc nào để tạo lệnh chat nhanh.",
  "onb.pendingSub": "Hoàn tất các bước cài đặt 1 lần bên dưới, sau đó hằng ngày chỉ cần gõ lệnh trong khung chat agy / claude.",
  "onb.step1Title": "1. Liên kết Trigger & CLI toàn máy",
  "onb.step2Title": "2. Khai báo App Frontend & Backend",
  "onb.step3Title": "3. Kết nối Backlog API Key",
  "onb.step4Title": "4. Chạy thử Demo & Lưu phiên đăng nhập (tùy chọn)",
  "onb.btnCopyInstall": "Copy lệnh cài",
  "onb.btnOpenEnv": "Mở Cài đặt dự án",
  "onb.btnEditEnv": "Sửa Cài đặt",
  "onb.btnSetBacklog": "Nhập Backlog Key",
  "onb.btnManageKey": "Đổi Key",
  "onb.btnRunDemo": "Chạy thử Demo",
  "onb.btnSaveAppAuth": "Đăng nhập App",
  "onb.btnSaveGhAuth": "Đăng nhập GitHub",
  "env.title": "Cài đặt dự án & Môi trường",
  "env.sub": "Chỉ cần dán đường dẫn thư mục dự án để tự quét app, port và lệnh chạy. Lưu an toàn ngoài Git (mode 0600).",
  "env.newWorkspace": "+ Dự án mới",
  "env.delete": "Xóa",
  "env.save": "Lưu thay đổi",
  "env.detectTitle": "1. Tự động quét từ thư mục dự án",
  "env.detectSub": "Dán đường dẫn repo trên máy (monorepo hoặc app đơn) rồi bấm Quét để tự điền sẵn toàn bộ app, port, lệnh chạy và GitHub repo.",
  "env.detectBtn": "Tự động quét",
  "env.appsTitle": "2. Các ứng dụng Frontend",
  "env.appsSub": "Chỉ cần 3 ô: Tên App, URL (kèm port) và Thư mục. Lệnh chạy, lệnh test và file đăng nhập được tự động xử lý.",
  "env.backendTitle": "3. Backend & Môi trường",
  "env.backendSub": "Chọn Frontend đang gọi tới Backend Dev/Staging có sẵn hay chạy Backend ở máy local.",
  "env.backlogTitle": "4. Kết nối Backlog",
  "env.backlogSub": "Nhập 1 lần để lệnh task / bug / qa tự lấy mô tả, bình luận và file đính kèm trên Backlog.",
  "env.advApps": "Tùy chọn nâng cao (Lệnh chạy, Lệnh test, Health URL, File đăng nhập, Repo)",
  "env.advEnv": "Tùy chọn nâng cao (Repo mặc định, Chính sách Port, Script kiểm thử)",
  "env.advStorage": "Tùy chọn bổ sung (Slack cảnh báo, Phiên GitHub, Thư mục lưu file)",
  "env.wsName": "Tên dự án (Workspace)",
  "env.envMode": "Chế độ Backend",
  "env.beUrl": "Đường dẫn API Backend",
  "env.beCwd": "Thư mục Backend",
  "env.beCmd": "Lệnh chạy Backend",
  "env.bkHost": "Tên miền Backlog (Space Host)",
  "env.bkKey": "Backlog API Key (lưu bảo mật cục bộ, mode 0600)",
  "env.appName": "Tên App",
  "env.appUrl": "Đường dẫn Frontend (kèm port)",
  "env.appFolder": "Thư mục App",
  "env.appLogin": "Đăng nhập",
  "env.appRemove": "Xóa",
  "env.unsaved": "Bạn có thay đổi cài đặt chưa lưu.",
  "env.discard": "Hủy",
  "evidence.title": "Video & Ảnh bằng chứng AC",
  "evidence.sub": "Xem video thao tác thực tế, ảnh chụp đóng khung từng AC, so sánh Trước/Sau và log API.",
  "logs.title": "Thống kê hiệu suất",
  "logs.sub": "Theo dõi lịch sử chạy, tỷ lệ đạt và thời gian tiết kiệm trên từng ticket.",
};

const DICT = { en: EN_STRINGS, vi: VI_STRINGS };
let currentLang = "en";

export function getLang() {
  return currentLang;
}

export function t(key) {
  return (DICT[currentLang] && DICT[currentLang][key]) || EN_STRINGS[key] || key;
}

export function applyLanguage(lang) {
  currentLang = lang === "vi" ? "vi" : "en";
  document.documentElement.lang = currentLang;
  try {
    localStorage.setItem("pr-delivery-lang", currentLang);
  } catch {
    // ignore storage errors
  }

  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  }

  const enBtn = document.getElementById("btn-lang-en");
  const viBtn = document.getElementById("btn-lang-vi");
  if (enBtn && viBtn) {
    enBtn.setAttribute("aria-pressed", String(currentLang === "en"));
    viBtn.setAttribute("aria-pressed", String(currentLang === "vi"));
    enBtn.classList.toggle("is-active", currentLang === "en");
    viBtn.classList.toggle("is-active", currentLang === "vi");
  }
}
