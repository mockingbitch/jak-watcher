# JakWatcher (thư mục dự án: claude-watcher)

Mini-app (macOS + Linux + Windows) theo dõi realtime mọi session **Claude Code** đang chạy trên máy, nhóm theo dự án:
trạng thái busy / cần bạn / xong / lỗi, thời gian turn hiện tại, tool đang chạy, ETA thống kê, cost. Widget nổi always-on-top + tray + notification. Có cả bản TUI chạy trong terminal.

Chỉ đọc metadata cục bộ (`~/.claude/sessions`, `~/.claude/projects/*.jsonl`), không gửi gì ra ngoài máy, không hiển thị nội dung hội thoại.

## Cài đặt

```bash
npm install
npm run build
npm test            # unit test cho core
```

## Chạy

```bash
# TUI trong terminal (q để thoát)
node packages/tui/dist/cli.js
node packages/tui/dist/cli.js --once      # in 1 snapshot JSON
node packages/tui/dist/cli.js --json      # stream JSON mỗi giây

# Widget Electron (always-on-top, tray)
npm run app
```

## Bật hooks (khuyến nghị, chính xác hơn cho "done" và "cần permission")

App vẫn chạy được không cần hooks (dựa trên registry + transcript). Để chính xác hơn, in snippet và merge vào `~/.claude/settings.json` (khoá `hooks`):

```bash
node packages/tui/dist/cli.js --hook-snippet
```

Hoặc trong widget: click `hooks: off · copy snippet` ở footer, hoặc menu tray → *Copy hook snippet*. App **không** tự sửa settings của bạn.

Hook gửi `POST http://127.0.0.1:48763/hook` và luôn `exit 0`, nên không bao giờ chặn Claude kể cả khi app tắt. Đổi port bằng `--port` (TUI) hoặc `hookPort` trong config.

**Windows:** snippet copy từ app chạy trên Windows dùng `curl.exe ... -o NUL ...; exit 0`. Claude Code chạy hook bằng Git Bash (mặc định), hoặc PowerShell nếu máy không có Git Bash. Lệnh này viết để chạy được ở cả hai, nhưng mới được kiểm tra trên bash; Git Bash là cách được khuyến nghị. `curl.exe` có sẵn từ Windows 10 1803. File settings nằm ở `%USERPROFILE%\.claude\settings.json`.

## Bubble + panel

Khi bật app chỉ có một **bubble cú đêm** (64px) luôn nổi trên mọi cửa sổ, mặc định ở mép phải màn hình. Hai mắt cú là đèn trạng thái: xanh dương busy, vàng cần bạn, đỏ lỗi, xanh lá khi vừa xong; nhắm mắt khi mọi session rảnh, chớp mắt mỗi 5–9s khi thức. Badge góc phải là số session busy (hoặc số cần bạn). Tray icon và logo panel dùng cùng hình cú.
- Màu theo trạng thái tổng: xanh dương + số = đang có N session busy, vàng + badge = có session cần bạn, đỏ = lỗi, xanh lá nháy = vừa xong, xám = tất cả rảnh.
- **Click** bubble: mở/đóng panel đầy đủ ngay cạnh bubble (tự chọn bên trái/phải theo vị trí). **Kéo** bubble để di chuyển, vị trí được nhớ. **Chuột phải**: menu.
- Trong panel: danh sách session theo dự án, elapsed, tool đang chạy, ETA, cost; các nút ghim 📌, gọn ☰, thu gọn ⤡, thoát ✕; footer có 🔔 thông báo, 🔊 âm thanh, lọc idle, độ mờ, copy hook snippet.
- **Hộp thoại comic**: khi một turn xong / Claude cần permission / lỗi, một bong bóng thoại có đuôi chỉ vào bubble hiện ra cạnh nó (xếp tối đa 3 tin, tự tắt sau 7–20s, rê chuột để giữ, click để mở panel). Tắt/bật ở tray → *Hộp thoại cạnh bubble* (`speech` trong config). Thông báo hệ thống là tùy chọn riêng.
- **Rê chuột** lên bubble: hộp thoại liệt kê nhanh các session đang chạy (không cần mở panel).
- **Tới cửa sổ**: trong hộp thoại và ngăn chi tiết session có nút nhảy thẳng tới cửa sổ của session đó. Session VS Code/Cursor: gọi `code <cwd>` nên editor tự đưa cửa sổ đúng thư mục lên trước (chạy được cả trên Wayland). Session CLI: tìm cửa sổ terminal có tiêu đề chứa tên dự án qua `wmctrl`/`xdotool` (Linux, chỉ X11), AppleScript (macOS) hoặc PowerShell (Windows; Windows có thể chỉ nháy nút trên taskbar thay vì đưa cửa sổ lên trước); nếu không tìm thấy, app báo và bạn có thể copy lệnh `claude --resume`.
- **Cài đặt** gom trong nút bánh răng: ghim panel, hộp thoại, thông báo, âm thanh, mở panel khi khởi động, ẩn session rảnh, độ mờ, copy hook snippet.
- Panel nhớ vị trí tương đối so với bubble sau khi bạn kéo nó.
- Menu tray có *Mở panel khi khởi động* nếu muốn panel hiện sẵn (`startExpanded` trong config, hoặc chạy với `--expanded`).

## Always-on-top hoạt động thế nào

- Mặc định bật. Tắt/bật bằng nút 📌 trên header, hoặc menu tray → *Ghim trên cùng*, hoặc `alwaysOnTop` trong `config.json`.
- Khi ghim, cửa sổ nằm trên mọi app khác, hiện trên mọi workspace, và (macOS) cả khi app khác đang fullscreen.
- **Linux Wayland (GNOME, KDE):** Wayland không có cơ chế always-on-top, nên app tự khởi động lại một lần qua XWayland (`--ozone-platform=x11`) để ghim được; vì vậy `npm run app` sẽ trả về terminal ngay, app chạy nền, thoát bằng tray → *Thoát*. Đặt `JAKWATCHER_WAYLAND=1` nếu muốn chạy Wayland thuần (khi đó phải tự ghim bằng menu cửa sổ của desktop: GNOME chuột phải thanh tiêu đề → *Always on Top*).
- **macOS:** dùng level `floating`, không cần cấu hình thêm. Lần đầu chạy, cho phép Notification khi macOS hỏi.
- **Windows:** ghim hoạt động sẵn. Icon nằm ở khay hệ thống (có thể bị gom vào mũi tên ^ ở taskbar: kéo ra ngoài để luôn thấy). Click trái icon khay = mở/đóng panel, chuột phải = menu.

## Trạng thái & ý nghĩa

| State | Nghĩa |
|---|---|
| `busy` | Claude đang chạy (thinking / tool: X / responding) |
| `cần bạn` / `permission` | Claude dừng để hỏi hoặc xin quyền. **Không phải xong.** |
| `done` (flash xanh 8s) | Turn vừa kết thúc bình thường; sau đó về `idle` |
| `error` | Turn kết thúc bằng API error |
| `idle` | Đang chờ prompt |
| `ended` | Process đã thoát (giữ 60s rồi ẩn) |

ETA = p50 (và p90) của các turn đã hoàn thành trong cùng dự án, **chỉ tính turn có gọi tool hoặc dài hơn 60s** (trả lời chat ngắn bị loại vì không nói lên gì về thời gian làm việc thật); dưới 3 mẫu hiện "chưa đủ lịch sử". Không có progress bar % vì vòng lặp agent không có tổng số bước.

## Dữ liệu

- Linux: `~/.config/jakwatcher/{config.json,history.json}`
- macOS: `~/Library/Application Support/jakwatcher/`
- Windows: `%APPDATA%\jakwatcher\`

## Đóng gói

```bash
npm run build
cd packages/app
npm run dist:linux     # AppImage + deb (x64). Cài deb: sudo apt install ./JakWatcher-<version>-linux-amd64.deb
npm run dist:win       # NSIS installer + portable .exe (x64): trên Linux cần wine có cả 32-bit (wine32:i386)
npx electron-builder --win zip --x64   # bản zip giải nén là chạy: build được từ Linux, không cần wine
npm run dist:mac       # dmg + zip (arm64, x64); CHỈ chạy trên macOS
npm run dist:mac-zip   # zip (arm64, x64) build từ Linux: không ký số, xem bên dưới
npx electron-builder --linux dir   # chỉ đóng gói thư mục để thử nhanh
```

File ra ở `packages/app/release/`, tên dạng `JakWatcher-<version>-<os>-<arch>.<ext>`.

AppImage cần `libfuse2` (Ubuntu 22.04+: `sudo apt install libfuse2t64`), hoặc chạy với `APPIMAGE_EXTRACT_AND_RUN=1`.

**Ký số (chưa có):** không bản nào được ký bằng chứng chỉ thật.
- Windows: SmartScreen sẽ cảnh báo "Windows protected your PC" → *More info* → *Run anyway*.
- macOS: bản build trên Mac được electron-builder ký ad-hoc; bản `.zip` build từ Linux thì không ký gì. Cả hai đều chưa notarize, nên lần đầu mở: chuột phải app → *Open*, hoặc `xattr -cr /Applications/JakWatcher.app`. Muốn phát hành cho người khác dùng thoải mái thì cần Apple Developer ID + notarize, và chứng chỉ code signing cho Windows.

App icon là hình cú tại `packages/app/build/icon.svg` (nguồn) và `icon.png` 1024px cùng bộ `build/icons/` 16–512px. Đổi icon: sửa SVG rồi rasterize lại bằng Electron (xem `scratchpad/mock/icon-shot.js` trong phiên tạo, hoặc bất kỳ công cụ SVG→PNG nào). Binary Linux tên `jakwatcher`; entry desktop "JakWatcher" trong nhóm Development.

## Cấu trúc

- `packages/core` — collector không phụ thuộc UI: registry, transcript tailer, hook server, state machine, history, ETA
- `packages/tui` — CLI/TUI
- `packages/app` — Electron widget
