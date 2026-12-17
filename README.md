# JakWatcher

Mini-app (Linux, Windows, macOS) theo dõi realtime mọi session **Claude Code** đang chạy trên máy, nhóm theo dự án: trạng thái busy / cần bạn / xong / lỗi, thời gian turn hiện tại, tool đang chạy, cost. Gồm một bubble nổi always-on-top, panel chi tiết, icon tray và thông báo. Có cả bản TUI chạy trong terminal.

Chỉ đọc metadata cục bộ (`~/.claude/sessions`, `~/.claude/projects/*.jsonl`) và không hiển thị nội dung hội thoại. Kết nối ra ngoài duy nhất là việc kiểm tra bản mới trên GitHub Releases (xem [Cập nhật](#cập-nhật)); tắt được trong cài đặt.

- [Cài đặt](#cài-đặt)
- [Bật hooks](#bật-hooks-khuyến-nghị)
- [Sử dụng](#bubble--panel)
- [Cập nhật](#cập-nhật)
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

App chạy được không cần hooks, dựa trên registry và transcript của Claude Code. Bật hooks giúp nhận biết ngay và chính xác hơn khi nào một turn **xong**, kết thúc bằng **câu hỏi**, còn **việc chạy nền**, và khi nào Claude **cần permission**.

1. Lấy đoạn cấu hình: menu tray → **Copy hook snippet**, hoặc click `hooks: off · copy snippet` ở footer panel. Chạy từ mã nguồn thì dùng `node packages/tui/dist/cli.js --hook-snippet`.
2. Dán khối `hooks` vào file settings của Claude Code. Nếu file đã có khoá `hooks` thì gộp vào, đừng ghi đè:
   - Linux, macOS: `~/.claude/settings.json`
   - Windows: `%USERPROFILE%\.claude\settings.json`
3. Mở session Claude Code mới. Footer panel chuyển thành `hooks on` khi app nhận được hook đầu tiên.

App **không** tự sửa settings của bạn. Hook gửi `POST http://127.0.0.1:48763/hook` và luôn `exit 0`, nên không bao giờ chặn Claude, kể cả khi app đang tắt. Đổi port bằng `hookPort` trong config (hoặc `--port` với TUI), rồi copy lại snippet.

**Nâng cấp từ v0.2.0:** snippet có thêm hai sự kiện `StopFailure` (lượt dừng vì lỗi API) và `Interrupt` (bạn bấm Esc, cần Claude Code 2.1.335 trở lên). Nên copy và dán lại. Chưa dán lại thì app vẫn nhận ra hai trường hợp này qua transcript và registry, chậm hơn vài giây.

Hook `Stop` gửi kèm câu trả lời cuối của Claude. App chỉ xem câu đó có kết thúc bằng dấu hỏi hay không, rồi bỏ đi: không lưu, không hiển thị. Cổng hook chỉ nghe trên `127.0.0.1` và từ chối mọi request đến từ trang web.

**Windows:** snippet copy từ app chạy trên Windows dùng `curl.exe ... -o NUL ...; exit 0`. Claude Code chạy hook bằng Git Bash, hoặc PowerShell nếu máy không có Git Bash. Lệnh được viết để chạy được ở cả hai, nhưng mới được kiểm tra trên bash, nên khuyến nghị dùng Git Bash. `curl.exe` có sẵn từ Windows 10 1803.

## Bubble + panel

Khi bật app chỉ có một **bubble cú đêm** luôn nổi trên mọi cửa sổ, mặc định ở mép phải màn hình. Hai mắt cú là đèn trạng thái: xanh dương busy, vàng cần bạn, đỏ lỗi, xanh lá khi vừa xong; nhắm mắt khi mọi session rảnh, chớp mắt mỗi 5–9s khi thức. Viền bubble "thở" chậm khi có session busy hoặc đang chờ bạn. Badge góc phải là số session busy (hoặc số cần bạn). Tray icon và logo panel dùng cùng hình cú.
- Màu theo trạng thái tổng: xanh dương + số = đang có N session busy, vàng + badge = có session cần bạn, đỏ = lỗi, xanh lá nháy = vừa xong, xám = tất cả rảnh.
- **Click** bubble: mở/đóng panel đầy đủ ngay cạnh bubble (tự chọn bên trái/phải theo vị trí). Nếu không ghim panel và nó đang bị cửa sổ khác che, click đưa nó lên trước thay vì đóng. **Kéo** bubble để di chuyển, vị trí được nhớ. **Chuột phải**: menu.
- Trong panel: danh sách session theo dự án, elapsed, tool đang chạy, việc nền, cost; các nút ghim 📌, gọn ☰, thu gọn ⤡, thoát ✕; footer có 🔔 thông báo, 🔊 âm thanh, lọc idle, độ mờ, copy hook snippet.
- **Hộp thoại comic**: khi một turn xong / Claude cần permission / lỗi, một bong bóng thoại có đuôi chỉ vào bubble hiện ra cạnh nó (xếp tối đa 3 tin, tự tắt sau 7–20s, rê chuột để giữ, click để tới cửa sổ). Tắt/bật ở tray → *Hộp thoại cạnh bubble* (`speech` trong config). Thông báo hệ thống là tùy chọn riêng.
- **Rê chuột** lên bubble: hộp thoại liệt kê nhanh các session đang chạy (không cần mở panel).
- **Đã xem**: session ở trạng thái *cần bạn* hoặc *lỗi* vì lượt trước kết thúc như vậy có nút **Đã xem** (trong panel và hộp thoại) để đưa về `idle` mà không phải trả lời. Khi Claude đang thật sự chờ (bảng câu hỏi, xin quyền) thì không có nút này.
- **Tới cửa sổ**: bấm vào một dòng session trong panel, vào hộp thoại, hoặc vào thông báo hệ thống là nhảy thẳng tới cửa sổ của session đó. Mũi tên ở cuối dòng mở ngăn chi tiết. Session VS Code/Cursor: gọi `code <cwd>` nên editor tự đưa cửa sổ đúng thư mục lên trước (chạy được cả trên Wayland). Session CLI: tìm cửa sổ terminal có tiêu đề chứa tên dự án qua `wmctrl`/`xdotool` (Linux, chỉ X11), AppleScript (macOS) hoặc PowerShell (Windows; Windows có thể chỉ nháy nút trên taskbar thay vì đưa cửa sổ lên trước); nếu không tìm thấy, app báo và bạn có thể copy lệnh `claude --resume`.
- **Tới cửa sổ trên GNOME (Ubuntu)**: Wayland không cho một app đưa cửa sổ của app khác lên trước. GNOME chỉ hiện thông báo *"… is ready"* để bạn tự bấm. Bấm **Cài** ở mục *Nhảy cửa sổ tức thì (GNOME)* trong Cài đặt: JakWatcher cài một extension nhỏ (`jakwatcher@tabtab.me`) để GNOME Shell đưa đúng cửa sổ lên ngay, cả VS Code lẫn terminal. Cần đăng xuất rồi đăng nhập lại một lần. Extension chỉ làm một việc là đưa cửa sổ lên trước; nó tìm cửa sổ theo process của session và tên thư mục, không gửi dữ liệu gì ra ngoài. Gỡ bằng ứng dụng *Extensions*, hoặc `gnome-extensions uninstall jakwatcher@tabtab.me`.
- **Thông báo hệ thống trên Linux** tự đóng sau 5 giây, mỗi lúc hiện một cái; nhiều cái cùng lúc thì xếp hàng. Khi đóng, GNOME xoá luôn thông báo khỏi danh sách thông báo; trạng thái từng session vẫn xem được ở bubble và panel.
- **Cài đặt** gom trong nút bánh răng: ghim panel, hộp thoại, thông báo, âm thanh, mở panel khi khởi động, chạy khi khởi động máy, chạy với quyền admin (chỉ Windows), ẩn session rảnh, độ mờ, copy hook snippet.
- Panel nhớ vị trí tương đối so với bubble sau khi bạn kéo nó.
- Menu tray có *Mở panel khi khởi động* nếu muốn panel hiện sẵn (`startExpanded` trong config, hoặc chạy với `--expanded`).

## Chạy khi khởi động máy

Bật mục **Chạy khi khởi động máy** trong Cài đặt (hoặc menu tray) để JakWatcher tự mở mỗi khi bạn đăng nhập.

| Hệ điều hành | App đăng ký ở đâu | Tắt từ bên ngoài app |
|---|---|---|
| Linux | File `~/.config/autostart/jakwatcher.desktop` (chuẩn XDG, chạy được trên GNOME, KDE, XFCE...) | Xoá file đó, hoặc tắt trong GNOME Tweaks › Ứng dụng khởi động |
| Windows | Khoá `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` | Task Manager › Startup apps |
| macOS | Mục đăng nhập (Login Items) của hệ thống | Cài đặt hệ thống › Chung › Mục đăng nhập |

- Mục này phản ánh trạng thái thật của hệ điều hành: tắt từ bên ngoài app thì lần mở sau công tắc trong app cũng tắt theo.
- Mục đăng ký chạy đúng file bạn đang dùng (file `.AppImage`, `/opt/JakWatcher/jakwatcher`, file portable `.exe`...). Nếu bạn chuyển file sang thư mục khác, lần mở tiếp theo app tự sửa lại đường dẫn.
- macOS: lần đầu bật có thể phải cho phép trong *Mục đăng nhập*. Để app trong `/Applications` trước khi bật, không chạy thẳng từ thư mục Downloads.
- Gỡ cài đặt **không** tự xoá mục này. Tắt công tắc trước khi gỡ, hoặc xoá tay theo bảng trên.

### Chạy với quyền admin (chỉ Windows)

Chỉ cần khi bạn mở terminal chạy Claude Code bằng *Run as administrator*. Windows không cho một app thường đưa cửa sổ của app chạy quyền admin lên trước, nên nút **Tới cửa sổ** không hoạt động với các terminal đó. Ngoài trường hợp này, việc theo dõi session không cần quyền admin.

- Bật mục này thì Windows hỏi UAC, rồi app tự mở lại với quyền admin. Từ đó trở đi, **mỗi lần mở app đều hỏi UAC**. Nếu bạn huỷ hộp thoại UAC, app vẫn chạy với quyền thường.
- Nếu bật cả *Chạy khi khởi động máy*, app dùng một tác vụ Task Scheduler tên `JakWatcher` (chạy với quyền cao nhất khi bạn đăng nhập) thay cho khoá Run, nên khởi động cùng máy **không** hỏi UAC. Xem hoặc xoá trong Task Scheduler › Task Scheduler Library.
- Tắt mục này: tác vụ trên bị xoá và app quay lại dùng khoá Run. App đang chạy vẫn giữ quyền admin tới khi bạn thoát.
- Nếu tài khoản Windows của bạn không phải admin và bạn nhập mật khẩu của một tài khoản admin khác vào UAC, app sẽ chạy dưới tài khoản kia và không thấy session của bạn. Trường hợp đó đừng bật mục này.

Trên Linux và macOS không có tùy chọn này: chạy bằng root thì app đọc `~/.claude` của root nên không thấy session nào của bạn.

## Cập nhật

Version đang dùng hiện ở cuối khung **Cài đặt** (nút bánh răng) và trong menu tray, kèm kiểu cài (AppImage, gói .deb, bản cài Windows...).

App tự kiểm tra bản mới trên GitHub Releases khoảng 15 giây sau khi mở, rồi cứ 6 giờ một lần. Khi có bản mới:
- Một hộp thoại cạnh bubble và một thông báo hệ thống báo *"Có bản mới vX.Y.Z"*, mỗi bản chỉ báo một lần.
- Header panel có nút **⬆ vX.Y.Z**. Bấm vào sẽ mở phần cập nhật trong Cài đặt.

Nút **Cập nhật** làm việc khác nhau tùy kiểu cài. File tải về luôn được đối chiếu với `SHA256SUMS.txt` của bản phát hành; không khớp thì bị xoá và không cài.

| Kiểu cài | Khi bấm Cập nhật |
|---|---|
| AppImage | Tải AppImage mới, thay file hiện tại, tự khởi động lại. Thư mục chứa AppImage phải ghi được. |
| .deb | Tải gói mới, hỏi mật khẩu (cửa sổ của hệ thống), cài bằng apt, tự khởi động lại. |
| Windows (bộ cài) | Tải `setup.exe` mới, đóng app và mở bộ cài; cài đè lên thư mục cũ. |
| macOS | Tải `.dmg` (hoặc `.zip`) vào Downloads và mở ra; bạn kéo app mới vào Applications để thay bản cũ. |
| Windows portable / zip, thư mục giải nén, chạy từ mã nguồn | Mở trang tải về để cập nhật thủ công. |

Bấm **Kiểm tra cập nhật** để kiểm tra ngay. Tắt việc tự kiểm tra bằng mục *Tự kiểm tra cập nhật* trong Cài đặt (`checkUpdates` trong `config.json`). Việc kiểm tra gửi một request tới `api.github.com`: GitHub thấy địa chỉ IP của bạn và version app (trong User-Agent), ngoài ra không gửi gì khác.

> Bản v0.1.0 chưa có tính năng này: cần tự cài bản mới một lần, từ đó trở đi app tự báo.
>
> **Gói .deb v0.2.0 và v0.3.0 trên Wayland** báo *"đã huỷ nhập mật khẩu"* mà không hiện hộp thoại mật khẩu, do lỗi của app. Cần tự cài v0.3.1 trở lên một lần bằng `sudo apt install ./JakWatcher-<version>-linux-amd64.deb`, sau đó nút Cập nhật hoạt động bình thường.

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
| `cần bạn` / `permission` | Claude đang mở bảng câu hỏi, đang xin quyền, hoặc đã dừng với câu cuối là một câu hỏi. **Không phải xong.** |
| `done` (flash xanh 8s) | Turn vừa kết thúc bình thường; sau đó về `idle` |
| `error` | Turn kết thúc bằng API error |
| `idle` | Đang chờ prompt. Nhãn *N việc nền*: lượt đã hết nhưng lệnh chạy nền, monitor... của nó vẫn chạy |
| `ended` | Process đã thoát (giữ 60s rồi ẩn) |

Bấm Esc giữa lượt thì session về `idle` ngay và không báo gì; Lịch sử ghi là *DỪNG*.

Lệnh chạy nền (build, dev server...) không giữ session ở `busy`, vì app không biết lệnh nào sẽ kết thúc. Thay vào đó thông báo hết lượt ghi *Còn N việc nền* thay cho *Xong rồi*. Agent chạy nền thì có giữ: session vẫn `busy` tới khi agent cuối cùng xong.

Không có progress bar % hay ước lượng thời gian còn lại, vì vòng lặp agent không có tổng số bước.

## Dữ liệu

`config.json`, `history.json` và cache của Chromium nằm ở:

- Linux: `~/.config/jakwatcher/`
- macOS: `~/Library/Application Support/jakwatcher/`
- Windows: `%APPDATA%\jakwatcher\`

Từ v0.3.0, lần mở đầu tiên app xoá khỏi `history.json` các lượt bị ghi lặp bởi v0.1.0; bản gốc được giữ ở `history.before-v0.3.0.json` cùng thư mục.

Gỡ cài đặt không xoá thư mục này, cũng không xoá mục [chạy khi khởi động máy](#chạy-khi-khởi-động-máy). Xoá tay nếu muốn dọn sạch.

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

- `packages/core` — collector không phụ thuộc UI: registry, transcript tailer, hook server, state machine, history
- `packages/tui` — CLI/TUI
- `packages/app` — Electron widget (bubble, panel, hộp thoại, tray); icon nguồn ở `packages/app/build/icon.svg`
