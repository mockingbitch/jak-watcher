# Phát hành JakWatcher

Quy trình build, kiểm tra và đăng một bản phát hành cho Linux, Windows và macOS. Hướng dẫn cài đặt cho người dùng nằm trong [README.md](README.md#cài-đặt).

## Tổng quan

| Nền tảng | File phát hành | Build ở đâu | Cần gì thêm |
|---|---|---|---|
| Linux | `.deb`, `.AppImage` (x64) | Linux | Không |
| Windows | `-setup.exe`, `-portable.exe` (x64) | Linux có wine, hoặc Windows | Linux: `wine` kèm `wine32:i386` |
| Windows | `.zip` (x64) | Linux hoặc Windows | Không |
| macOS | `.dmg` + `.zip` (arm64, x64) | **Chỉ macOS** | Không |
| macOS | `.zip` (arm64, x64), không ký | Linux | Không |

Mọi file ra ở `packages/app/release/`, tên dạng `JakWatcher-<version>-<os>-<arch>.<ext>`. Cấu hình đóng gói nằm trong khoá `build` của [packages/app/package.json](packages/app/package.json).

## 1. Chuẩn bị máy build

**Linux (Ubuntu/Debian):**

```bash
# Để build bộ cài NSIS và bản portable cho Windows.
# Phần khung của bộ cài là chương trình 32-bit, nên cần cả wine32.
sudo dpkg --add-architecture i386
sudo apt update
sudo apt install -y wine wine64 wine32:i386
wine --version

# Để chạy thử AppImage trên Ubuntu 22.04+
sudo apt install -y libfuse2t64
```

Đừng dùng tùy chọn `toolsets.wine` của electron-builder thay cho wine hệ thống. Bản wine nó tải về (1.0.1) thiếu `lib/wine/x86_64-windows` và lỗi `ntdll ... c0000135` khi chạy.

**macOS:** chỉ cần Node.js và npm. electron-builder tự ký ad-hoc khi không có chứng chỉ.

**Windows:** chỉ cần Node.js và npm.

## 2. Cập nhật phiên bản

Tên file phát hành lấy từ `version` trong `packages/app/package.json`. Để các package khớp nhau, đổi `version` ở cả 4 file `package.json` (gốc, `core`, `tui`, `app`) và cả phần phụ thuộc `"@jakwatcher/core": "<version>"` trong `app` và `tui`, rồi chạy `npm install` để cập nhật `package-lock.json`.

```bash
git switch -c release/v0.2.0
# sửa version như trên
npm install
```

## 3. Build và test

```bash
npm install
npm run build
npm test
```

## 4. Đóng gói

Từ thư mục `packages/app`:

```bash
cd packages/app
rm -rf release

# Linux: .deb + AppImage
npm run dist:linux

# Windows: bộ cài NSIS + portable (cần wine nếu build trên Linux), và bản zip
npm run dist:win
npx electron-builder --win zip --x64

# macOS
npm run dist:mac                               # trên Mac: dmg + zip, arm64 và x64
npx electron-builder --mac zip --arm64 --x64   # trên Linux: chỉ zip, không ký
```

Với macOS, luôn ghi rõ `--arm64 --x64`. Nếu chỉ ghi `--mac zip`, electron-builder bỏ qua danh sách kiến trúc trong cấu hình và chỉ build x64.

Tạo file checksum:

```bash
cd release
sha256sum JakWatcher-*-*.{deb,AppImage,exe,zip,dmg} 2>/dev/null > SHA256SUMS.txt
cat SHA256SUMS.txt
```

## 5. Kiểm tra trước khi phát hành

App có chế độ smoke test: tự mở bubble, panel và hộp thoại, chụp ảnh từng màn hình rồi thoát. Dùng thư mục dữ liệu tạm để không đụng vào cấu hình thật:

```bash
export XDG_CONFIG_HOME=$(mktemp -d)
SMOKE_SHOT=/tmp/jw-smoke.png ./release/linux-unpacked/jakwatcher --smoke
ls /tmp/jw-smoke*.png    # phải có 7 ảnh: bubble, panel, compact, detail, hist, settings, speech
```

Trên Wayland app tự khởi động lại qua XWayland, nên lệnh trả về ngay. Đợi khoảng 15–20 giây rồi mới xem ảnh.

Checklist:

- [ ] `npm test` pass.
- [ ] Smoke test bản `linux-unpacked` ra đủ 7 ảnh, xem bằng mắt không vỡ giao diện.
- [ ] AppImage chạy được: `./JakWatcher-*.AppImage --smoke` với `SMOKE_SHOT` như trên.
- [ ] `.deb`: `apt-get -s install ./JakWatcher-*-linux-amd64.deb` không báo thiếu phụ thuộc. Nếu cài thật, mở từ menu ứng dụng phải chạy `/opt/JakWatcher/jakwatcher`.
- [ ] Gói Windows có đủ nội dung (xem bên dưới).
- [ ] *Chạy khi khởi động máy* trên Linux: bật trong Cài đặt thì có `~/.config/autostart/jakwatcher.desktop` (`desktop-file-validate` không báo lỗi), `gio launch` file đó mở được app; tắt thì file bị xoá.
- [ ] Bản Windows và macOS: chạy thử trên máy thật nếu có. Bản build trên Linux chưa được kiểm tra trên Windows hay macOS thật. Trên Windows nhớ thử: bật/tắt chạy khi khởi động (Task Manager › Startup apps), bật quyền admin (UAC, app mở lại có quyền admin, huỷ UAC thì app vẫn chạy), bật cả hai rồi đăng xuất/đăng nhập (tác vụ `JakWatcher` trong Task Scheduler, không hỏi UAC).

**Kiểm tra gói Windows trên Linux.** Không cài thử được bộ cài dưới wine: trước khi cài, trình cài dùng PowerShell kiểm tra app có đang chạy không, mà PowerShell của wine là bản giả luôn báo "có", nên trình cài dừng với mã 2. Thay vào đó, kiểm tra nội dung bằng 7-Zip mà electron-builder đã tải về:

```bash
Z=$(find ~/.cache/electron-builder -name 7zz -type f | head -1)
$Z l release/JakWatcher-*-win-x64-setup.exe | grep -E 'app-64.7z|Uninstall'
```

Phải thấy `app-64.7z` (dữ liệu app) và `Uninstall JakWatcher.exe`.

Nếu vẫn muốn chạy bộ cài dưới wine, dùng một `WINEPREFIX` riêng. Lưu ý wine tự liên kết Desktop và Documents của prefix sang thư mục home thật, nên hãy thay các liên kết đó bằng thư mục thường trước khi chạy bộ cài.

## 6. Đăng bản phát hành

```bash
git commit -am "Release v0.2.0"
git tag v0.2.0
git push origin release/v0.2.0 --tags
```

Tạo release trên GitHub, đính kèm các file trong `packages/app/release/`: `.deb`, `.AppImage`, `-setup.exe`, `-portable.exe`, `-win-x64.zip`, các file macOS (`.dmg` nếu build trên Mac, và `.zip`) cùng `SHA256SUMS.txt`. Không cần đính kèm `*.blockmap`, `builder-debug.yml` và các thư mục `*-unpacked`.

- Qua giao diện web: *Releases → Draft a new release*, chọn tag, kéo thả các file vào.
- Qua GitHub CLI (cần cài `gh` và chạy `gh auth login`):

```bash
cd packages/app/release
# release-notes.md: tự viết trước (thay đổi chính, lưu ý chưa ký số, link hướng dẫn cài)
gh release create v0.2.0 --repo mockingbitch/jak-watcher --title "JakWatcher v0.2.0" --notes-file release-notes.md \
  JakWatcher-0.2.0-*.{deb,AppImage,exe,zip} SHA256SUMS.txt
```

Nếu có bản `.dmg` build trên Mac, thêm `JakWatcher-0.2.0-*.dmg` vào cuối lệnh.

Release notes nên nhắc người dùng rằng app chưa được ký số, và trỏ tới hướng dẫn cài trong README.

**Để tính năng cập nhật trong app hoạt động**, bản phát hành phải:
- Được publish, không để draft hay prerelease. App chỉ đọc `releases/latest` của `mockingbitch/jak-watcher`.
- Có tag dạng `vX.Y.Z` lớn hơn version đang cài.
- Có `SHA256SUMS.txt` liệt kê mọi file cài đặt. Thiếu file này, hoặc thiếu dòng của gói tương ứng, thì app từ chối cập nhật tại chỗ.
- Giữ nguyên quy ước tên file `JakWatcher-<version>-<os>-<arch>.<ext>` (`-linux-x86_64.AppImage`, `-linux-amd64.deb`, `-win-x64-setup.exe`, `-mac-<arch>.dmg` / `.zip`). App chọn file theo hậu tố này (`packages/core/src/update.ts`).

**Thử luồng cập nhật trước khi phát hành.** Biến `JAKWATCHER_UPDATE_API` trỏ app sang một server giả lập GitHub, khi đó app cũng bỏ qua yêu cầu file phải tải từ `github.com`. Server chỉ cần trả JSON dạng `releases/latest` (`tag_name`, `html_url`, `assets[].name/size/browser_download_url`) và phục vụ các file. Cách đã dùng: build hai AppImage với `-c.extraMetadata.version=<cũ>` và `<mới>`, chạy bản cũ với `APPIMAGE_EXTRACT_AND_RUN=1 JAKWATCHER_UPDATE_API=http://127.0.0.1:<port>/releases/latest`, bấm Cập nhật, rồi kiểm tra app khởi động lại thành version mới. Thêm `--remote-debugging-port=<port>` nếu muốn điều khiển panel bằng script qua DevTools Protocol.

## Ký số (chưa làm)

Hiện chưa có bản nào được ký bằng chứng chỉ thật:

- **Windows:** SmartScreen cảnh báo ở lần chạy đầu. Muốn hết cảnh báo cần chứng chỉ code signing, cấu hình qua `win.signtoolOptions` hoặc biến môi trường `CSC_LINK` / `CSC_KEY_PASSWORD`.
- **macOS:** bản build trên Mac được ký ad-hoc, bản `.zip` build từ Linux thì không ký gì. Cả hai đều chưa notarize. Muốn phát hành rộng rãi cần Apple Developer ID, rồi cấu hình `mac.identity` và `notarize` trong electron-builder, build trên Mac.

## Lưu ý đã gặp

- **Launcher cũ lấn át bản cài (Linux).** Một file `~/.local/share/applications/jakwatcher.desktop` ở cấp người dùng sẽ được ưu tiên hơn file của gói `.deb`, vì trùng tên. Nếu mở từ menu mà chạy sai bản, hoặc không lên, hãy kiểm tra file này.
- **WM_CLASS.** Lúc chạy, cửa sổ app có WM_CLASS là `jakwatcher-app` (lấy từ tên package), không phải `JakWatcher`. Vì vậy `linux.desktop.entry.StartupWMClass` được đặt cố định là `jakwatcher-app`, để dock GNOME gắn cửa sổ với đúng icon. Nếu đổi tên package hoặc thêm `desktopName`, kiểm tra lại bằng `xprop WM_CLASS`.
- **File `.desktop`.** electron-builder ghi đè `Comment` và `Categories` bằng `description` và `linux.category`. Muốn đổi thì sửa hai trường đó, không sửa trong `desktop.entry`.
- **AppImage trên Wayland.** Khi tự khởi động lại qua XWayland, app phải chạy lại chính file `$APPIMAGE`, vì thư mục mount của AppImage biến mất khi process đầu thoát. Việc này đã được xử lý trong `packages/app/src/main.ts`.
- **Không dùng `app.relaunch()` trên Linux.** Chromium khởi động process mới với cờ `NoNewPrivs`, và mọi chương trình con thừa hưởng cờ này, nên `pkexec` và `sudo` thất bại ngay. Dùng `startCopy()` trong `packages/app/src/relaunch.ts`. Kiểm tra: `grep NoNewPrivs /proc/<pid>/status` phải là 0. AppImage không cần quyền admin nên thử AppImage không phát hiện được lỗi này; phải thử cập nhật cả gói `.deb`.
- **Metadata `.deb`.** `homepage` và `author` (gồm cả email người duy trì gói) trong `packages/app/package.json` là bắt buộc để build `.deb`.
