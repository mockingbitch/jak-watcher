# JakWatcher

Mini-app (Linux, Windows, macOS) theo dõi realtime mọi session **Claude Code** đang chạy trên máy, nhóm theo dự án: trạng thái busy / cần bạn / xong / lỗi, thời gian turn hiện tại, tool đang chạy, ETA thống kê, cost. Gồm một bubble nổi always-on-top, panel chi tiết, icon tray và thông báo. Có cả bản TUI chạy trong terminal.

Chỉ đọc metadata cục bộ (`~/.claude/sessions`, `~/.claude/projects/*.jsonl`). Không gửi gì ra ngoài máy, không hiển thị nội dung hội thoại.

- [Cài đặt](#cài-đặt)
- [Bật hooks](#bật-hooks-khuyến-nghị)
- [Sử dụng](#bubble--panel)
- [Chạy từ mã nguồn](#chạy-từ-mã-nguồn)
- Phát hành bản mới: xem [RELEASE.md](RELEASE.md)

## Cài đặt

Tải file cho hệ điều hành của bạn ở trang [Releases](https://github.com/mockingbitch/jak-watcher/releases). Tên file có dạng `JakWatcher-<version>-<os>-<arch>.<ext>`.

| Hệ điều hành | File | Ghi chú |
|---|---|---|
| Ubuntu / Debian | `JakWatcher-<version>-linux-amd64.deb` | Khuyến nghị: có mục trong menu ứng dụng, gỡ bằng apt |
| Linux khác | `JakWatcher-<version>-linux-x86_64.AppImage` | Một file chạy được trên mọi distro |
| Windows 10/11 | `JakWatcher-<version>-win-x64-setup.exe` | Bộ cài, có shortcut và trình gỡ cài đặt |
| Windows (không cài) | `JakWatcher-<version>-win-x64-portable.exe` hoặc `-win-x64.zip` | Chạy ngay, không ghi vào hệ thống |
| macOS Apple Silicon (M1+) | `JakWatcher-<version>-mac-arm64.dmg` hoặc `.zip` | |
| macOS Intel | `JakWatcher-<version>-mac-x64.dmg` hoặc `.zip` | |

Mọi bản đều là x64, riêng macOS có thêm arm64. Kiểm tra file tải về bằng `SHA256SUMS.txt` đi kèm:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing      # Linux
shasum -a 256 -c SHA256SUMS.txt --ignore-missing  # macOS
```

```powershell
Get-FileHash .\JakWatcher-<version>-win-x64-setup.exe   # Windows: so với dòng tương ứng trong SHA256SUMS.txt
```

> **Chưa có ký số.** Không bản nào được ký bằng chứng chỉ thật, nên Windows và macOS sẽ cảnh báo ở lần mở đầu tiên. Cách mở được ghi ở từng mục bên dưới.

### Linux: .deb (Ubuntu, Debian)

```bash
sudo apt install ./JakWatcher-<version>-linux-amd64.deb
```

Mở từ menu ứng dụng (tìm "JakWatcher") hoặc gõ `jakwatcher` trong terminal. App được cài vào `/opt/JakWatcher`, kèm một profile AppArmor để sandbox của Chromium chạy được trên Ubuntu 24.04 trở lên.

Gỡ cài đặt: `sudo apt remove jakwatcher`.

### Linux: AppImage

```bash
chmod +x JakWatcher-<version>-linux-x86_64.AppImage
./JakWatcher-<version>-linux-x86_64.AppImage
```

AppImage cần `libfuse2`. Ubuntu 22.04 trở lên không cài sẵn: `sudo apt install libfuse2t64`. Nếu không muốn cài, chạy với `APPIMAGE_EXTRACT_AND_RUN=1 ./JakWatcher-....AppImage`.

### Windows

**Bộ cài (`setup.exe`):** chạy file, chọn cài *chỉ cho bạn* (mặc định, không cần quyền admin, vào `%LOCALAPPDATA%\Programs\JakWatcher`) hoặc cho mọi user, rồi chọn thư mục cài nếu muốn. Gỡ ở *Settings → Apps → Installed apps → JakWatcher*.

**Portable (`portable.exe`) hoặc `.zip`:** không cần cài. `portable.exe` giải nén vào thư mục tạm mỗi lần mở nên khởi động chậm hơn một chút. Bản `.zip` thì giải nén một lần rồi chạy `JakWatcher.exe`.

Lần đầu mở, SmartScreen báo *"Windows protected your PC"*: bấm **More info → Run anyway**.

Icon nằm ở khay hệ thống, có thể bị gom vào mũi tên `^` trên taskbar (kéo ra ngoài để luôn thấy). Click trái icon khay để mở/đóng panel, chuột phải để mở menu.

### macOS

**`.dmg`:** mở file, kéo **JakWatcher** vào **Applications**.
**`.zip`:** giải nén, kéo `JakWatcher.app` vào **Applications**.

Vì app chưa được notarize, lần đầu mở: chuột phải vào app → **Open** → **Open**. Nếu macOS báo app "bị hỏng" (thường gặp với bản `.zip`), chạy:

```bash
xattr -cr /Applications/JakWatcher.app
```

App chạy ẩn khỏi Dock, chỉ có bubble và icon trên thanh menu. Lần đầu chạy, cho phép Notification khi macOS hỏi.

Gỡ cài đặt: xoá `JakWatcher.app` khỏi Applications. Dữ liệu nằm ở thư mục ghi trong mục [Dữ liệu](#dữ-liệu).

### Lưu ý chung

- Mỗi lúc chỉ chạy một instance. Mở lần thứ hai thì app chỉ đưa cửa sổ đang chạy lên trước rồi thoát.
- Bản cài và bản chạy từ mã nguồn dùng chung thư mục dữ liệu, nên giữ nguyên cấu hình và lịch sử khi chuyển qua lại.
- Thoát hẳn app: chuột phải bubble hoặc icon tray → **Thoát**.

## Bật hooks (khuyến nghị)

App chạy được không cần hooks, dựa trên registry và transcript của Claude Code. Bật hooks giúp nhận biết chính xác hơn khi nào một turn **xong** và khi nào Claude **cần permission**.

1. Lấy đoạn cấu hình: menu tray → **Copy hook snippet**, hoặc click `hooks: off · copy snippet` ở footer panel. Chạy từ mã nguồn thì dùng `node packages/tui/dist/cli.js --hook-snippet`.
2. Dán khối `hooks` vào file settings của Claude Code. Nếu file đã có khoá `hooks` thì gộp vào, đừng ghi đè:
   - Linux, macOS: `~/.claude/settings.json`
   - Windows: `%USERPROFILE%\.claude\settings.json`
3. Mở session Claude Code mới. Footer panel chuyển thành `hooks on` khi app nhận được hook đầu tiên.

App **không** tự sửa settings của bạn. Hook gửi `POST http://127.0.0.1:48763/hook` và luôn `exit 0`, nên không bao giờ chặn Claude, kể cả khi app đang tắt. Đổi port bằng `hookPort` trong config (hoặc `--port` với TUI), rồi copy lại snippet.

**Windows:** snippet copy từ app chạy trên Windows dùng `curl.exe ... -o NUL ...; exit 0`. Claude Code chạy hook bằng Git Bash, hoặc PowerShell nếu máy không có Git Bash. Lệnh được viết để chạy được ở cả hai, nhưng mới được kiểm tra trên bash, nên khuyến nghị dùng Git Bash. `curl.exe` có sẵn từ Windows 10 1803.

## Bubble + panel

Khi bật app chỉ có một **bubble cú đêm** luôn nổi trên mọi cửa sổ, mặc định ở mép phải màn hình. Hai mắt cú là đèn trạng thái: xanh dương busy, vàng cần bạn, đỏ lỗi, xanh lá khi vừa xong; nhắm mắt khi mọi session rảnh, chớp mắt mỗi 5–9s khi thức. Viền bubble "thở" chậm khi có session busy hoặc đang chờ bạn. Badge góc phải là số session busy (hoặc số cần bạn). Tray icon và logo panel dùng cùng hình cú.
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
- **Linux Wayland (GNOME, KDE):** Wayland không có cơ chế always-on-top, nên app tự khởi động lại một lần qua XWayland (`--ozone-platform=x11`) để ghim được. Vì vậy lệnh chạy app trả về terminal ngay, app chạy nền; thoát bằng tray → *Thoát*. Đặt `JAKWATCHER_WAYLAND=1` nếu muốn chạy Wayland thuần (khi đó phải tự ghim bằng menu cửa sổ của desktop: GNOME chuột phải thanh tiêu đề → *Always on Top*).
- **macOS:** dùng level `floating`, không cần cấu hình thêm.
- **Windows:** ghim hoạt động sẵn.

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

`config.json`, `history.json` và cache của Chromium nằm ở:

- Linux: `~/.config/jakwatcher/`
- macOS: `~/Library/Application Support/jakwatcher/`
- Windows: `%APPDATA%\jakwatcher\`

Gỡ cài đặt không xoá thư mục này. Xoá tay nếu muốn dọn sạch.

## Xử lý sự cố

| Triệu chứng | Cách xử lý |
|---|---|
| Bấm mở mà không thấy gì (Linux) | Có thể một instance khác đang chạy: `ss -ltnp \| grep 48763` cho biết process nào giữ cổng hook. Ngoài ra kiểm tra không còn file `jakwatcher.desktop` cũ trong `~/.local/share/applications/` lấn át bản cài. |
| AppImage báo `libfuse.so.2` | `sudo apt install libfuse2t64`, hoặc chạy với `APPIMAGE_EXTRACT_AND_RUN=1`. |
| Footer báo `hooks off` | Chưa dán snippet, hoặc chưa mở session mới sau khi dán. Xem [Bật hooks](#bật-hooks-khuyến-nghị). |
| Session không hiện, hoặc trạng thái sai sau khi cập nhật Claude Code | App dựa vào file registry nội bộ, không được tài liệu hoá, của Claude Code (`~/.claude/sessions/*.json`), nên có thể bị ảnh hưởng khi định dạng đổi. Báo lỗi kèm phiên bản Claude Code. |
| macOS báo app "bị hỏng" | `xattr -cr /Applications/JakWatcher.app` |

## Chạy từ mã nguồn

Cần Node.js và npm (đã dùng Node.js 24).

```bash
npm install
npm run build
npm test            # unit test cho core

# TUI trong terminal (q để thoát)
node packages/tui/dist/cli.js
node packages/tui/dist/cli.js --once      # in 1 snapshot JSON
node packages/tui/dist/cli.js --json      # stream JSON mỗi giây

# Widget Electron (always-on-top, tray)
npm run app
```

Đóng gói và phát hành: xem [RELEASE.md](RELEASE.md).

## Cấu trúc

- `packages/core` — collector không phụ thuộc UI: registry, transcript tailer, hook server, state machine, history, ETA
- `packages/tui` — CLI/TUI
- `packages/app` — Electron widget (bubble, panel, hộp thoại, tray); icon nguồn ở `packages/app/build/icon.svg`
