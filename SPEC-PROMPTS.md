# jakwatcher — Phân tích bài toán & bộ prompt xây dựng

Ngày: 2026-12-15 · Môi trường khảo sát: Claude Code 2.1.347, Linux (macOS dùng cùng layout `~/.claude`).

## 1. Nguồn dữ liệu có sẵn (đã xác minh trên máy)

| Nguồn | Đường dẫn | Cho biết gì | Độ tin cậy |
|---|---|---|---|
| **Session registry** | `~/.claude/sessions/<pid>.json` | `pid, sessionId, cwd, name, status ("idle"/"busy"), statusUpdatedAt, startedAt, entrypoint (cli/claude-vscode), version` | Cao, realtime, zero-config. Nhưng là format nội bộ, có thể đổi giữa các bản. File stale có thể còn lại khi process chết → phải check pid còn sống. |
| **Transcript** | `~/.claude/projects/<cwd thay "/" bằng "-">/<sessionId>.jsonl` | Mỗi dòng 1 JSON: `type` (user/assistant/...), `timestamp`, `cwd`, `gitBranch`, `isSidechain`; `message.content[]` có `tool_use{name,input}` và `text`; dòng `type:"cost-state"` có `totalCostUSD, totalAPIDuration, totalToolDuration, totalLinesAdded/Removed` | Cao cho "đang làm gì". File lớn (hàng nghìn dòng) → phải tail theo offset. |
| **Hooks** | cấu hình trong `~/.claude/settings.json` | `UserPromptSubmit, PreToolUse, PostToolUse, Notification (permission/idle), Stop, SubagentStop, SessionStart, SessionEnd` → hook gọi `curl POST http://127.0.0.1:<port>/hook` | Chính xác nhất cho "done" và "đang chờ permission". Cần user bật 1 lần. |
| **Process** | `ps`, Linux `/proc/<pid>/cwd`, macOS `lsof -a -p <pid> -d cwd -Fn` | Fallback khi registry thiếu | Thấp hơn, chậm trên macOS nếu gọi liên tục. |
| **Unix socket** | `/run/user/<uid>/cc-socks/<pid>.sock` (Linux) | Kênh messaging nội bộ của Claude Code | Không nên dùng: giao thức nội bộ, chưa có tài liệu. |

## 2. Phân tích bài toán — tách thành 5 bài con

1. **Discovery**: liệt kê session đang sống, map session → project (cwd + git branch). Một project có nhiều session (ví dụ `x-purchase` đang có 2). Có cả session VS Code và CLI.
2. **State**: mỗi session ở 1 trong các trạng thái: `starting → busy (thinking | tool:<name>) → waiting_input (permission | question) → idle (turn xong) → ended (pid chết)`.
3. **Progress & ETA**: xem mục 3 — "tiến độ %" không tồn tại thật, chỉ có elapsed + hoạt động + ước lượng thống kê.
4. **Done notification**: "done" = chuyển `busy → idle` **và** message cuối không phải câu hỏi / permission prompt.
5. **Display**: widget nhỏ, always-on-top, hiện trên mọi workspace, tray/menubar, chạy được cả macOS + Linux.

## 3. Biện luận đối chứng

| Giả định ban đầu | Phản biện | Kết luận thiết kế |
|---|---|---|
| "Hiển thị % tiến độ của process" | Vòng lặp agent không có tổng số bước; Claude không biết trước sẽ gọi bao nhiêu tool. Progress bar % sẽ là số bịa. | Hiển thị **state + elapsed + tool hiện tại + số tool call**. Không có thanh %. |
| "Ước lượng thời gian chạy" | Không ước lượng được từ bên trong 1 turn. Nhưng **có thể** ước lượng thống kê: lịch sử các turn busy đã hoàn thành của chính project đó. | ETA = p50/p90 lịch sử turn của project, hiện dạng `~4m (thường 2–9m)`, gắn nhãn ước lượng. Dưới 3 mẫu → hiện `—`. |
| "Báo done khi thành công" | Hook `Stop` bắn mỗi khi Claude ngừng trả lời, kể cả khi nó dừng để **hỏi** hoặc **xin permission**. Đó là "chờ bạn", không phải "xong". Ngoài ra "xong turn" ≠ "task thành công" (test fail vẫn stop). | 3 loại kết thúc: `done` (idle bình thường), `needs_you` (permission/câu hỏi/AskUserQuestion), `error` (API error, abort). Chỉ `needs_you` và `done` mới notify; màu khác nhau. |
| "Chỉ cần poll `ps`" | `ps` không cho biết busy/idle, không cho session id, trên macOS lấy cwd phải gọi `lsof` (chậm). | Registry là nguồn chính; `ps` chỉ để xác nhận pid sống. |
| "Chỉ dùng hooks là đủ" | Hooks chính xác nhưng phải cấu hình; session đã mở trước khi bật hook sẽ không gửi event; mất event nếu app chưa chạy. | **Hybrid**: registry + transcript tail là nền zero-config; hooks là lớp nâng cao để chính xác hơn. |
| "Đọc transcript để biết nó đang làm gì" | Transcript chứa code, secrets, nội dung dự án. Đọc toàn file mỗi giây sẽ tốn CPU. | Chỉ tail từ offset cuối; chỉ trích **metadata** (tool name, timestamp, cost), không hiển thị nội dung text/thinking. Không gửi gì ra khỏi máy. |
| "Format registry ổn định" | Là file nội bộ của Claude Code, có thể đổi khi update. | Tách adapter layer; khi registry không parse được, fallback: busy nếu transcript mtime đổi trong 5s. |
| "Build native cho từng OS" | 2 codebase (Swift + GTK) gấp đôi công sức cho 1 tool cá nhân. | Một codebase web-tech. **Electron + TypeScript** (always-on-top, tray, notification ổn định trên cả macOS, X11, Wayland). Tauri v2 nhẹ hơn nhưng cần Rust + webkit2gtk, hay gặp lỗi Wayland; chọn nếu bạn chấp nhận. Core collector tách thành package riêng, không phụ thuộc Electron, có mode `--tui` chạy trong terminal. |
| "Subagent cũng là tiến độ" | Subagent (`isSidechain: true`, `SubagentStop`) chạy song song bên trong 1 session; đếm chúng là turn sẽ làm sai ETA. | Hiện số subagent đang chạy như 1 badge phụ, không tính vào turn của session. |

## 4. Kiến trúc đề xuất

```
packages/core        (TypeScript, không UI)
  ├─ sources/registry.ts    watch ~/.claude/sessions, check pid alive
  ├─ sources/transcript.ts  tail jsonl theo offset, parse metadata
  ├─ sources/hooks.ts       HTTP server 127.0.0.1:<port>/hook
  ├─ state/machine.ts       merge 3 nguồn → state mỗi session
  ├─ history/store.ts       SQLite (better-sqlite3) tại ~/.config/jakwatcher/history.db
  └─ eta.ts                 p50/p90 theo project
packages/app         (Electron)  floating widget + tray + notification
packages/tui         (ink hoặc blessed) chạy `jakwatcher --tui`
```

Thứ tự xây: **core + tui trước** (xác nhận data layer đúng với fixture thật), rồi mới Electron.

---

## 5. PROMPT POSITIVE (dán vào Claude Code để build)

```
Xây dựng `jakwatcher`: mini-app desktop cho macOS và Linux, theo dõi realtime mọi session
Claude Code đang chạy trên máy, nhóm theo dự án, cửa sổ nhỏ always-on-top.

NGUỒN DỮ LIỆU (đã xác minh với Claude Code 2.1.347, dùng đúng các field này):
1. Registry `~/.claude/sessions/<pid>.json`: {pid, sessionId, cwd, name, status: "idle"|"busy",
   statusUpdatedAt, startedAt, entrypoint: "cli"|"claude-vscode", version}. Coi là nguồn chính cho
   state. Luôn kiểm tra pid còn sống (process.kill(pid, 0)); bỏ qua file có pid chết.
2. Transcript `~/.claude/projects/<cwd với "/" thay bằng "-">/<sessionId>.jsonl`, mỗi dòng 1 JSON:
   - type "user" | "assistant", timestamp ISO, cwd, gitBranch, isSidechain
   - message.content[] gồm {type:"tool_use", name, input} | {type:"text"} | {type:"thinking"}
   - dòng type "cost-state": totalCostUSD, totalAPIDuration, totalToolDuration,
     totalLinesAdded, totalLinesRemoved
   Dùng để biết tool đang chạy, đếm tool call trong turn, phát hiện AskUserQuestion, cost.
3. Hooks (tuỳ chọn): app chạy HTTP server tại 127.0.0.1:<port>/hook nhận POST JSON từ các hook
   UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, SubagentStop, SessionStart,
   SessionEnd. README phải in sẵn snippet JSON để user tự dán vào ~/.claude/settings.json
   (lệnh hook: curl -s -X POST -H 'Content-Type: application/json' -d @- http://127.0.0.1:<port>/hook).

STATE MACHINE mỗi session (merge 3 nguồn, hook ưu tiên > registry > transcript):
  starting → busy(detail: "thinking" | "tool: Bash" | "tool: Edit" ...) → waiting_input(permission | question)
  → idle → ended.
  - busy→idle = DONE cho turn đó. Nếu message assistant cuối chứa AskUserQuestion hoặc Notification
    hook báo permission_prompt → trạng thái là needs_you, không phải done.
  - Phát hiện error khi transcript có api error / abort → trạng thái error.
  - Session ended khi pid chết hoặc SessionEnd.

HIỂN THỊ (Electron + TypeScript, 1 codebase):
  - Cửa sổ floating nhỏ (mặc định 360×auto), alwaysOnTop, visibleOnAllWorkspaces, frameless,
    có nút ghim/bỏ ghim, opacity chỉnh được, nhớ vị trí.
  - Nhóm theo project = basename(cwd) + gitBranch. Mỗi session 1 dòng:
    [badge màu state] tên session | elapsed turn hiện tại | tool hiện tại | ETA | cost USD | số subagent.
  - Màu: busy xanh dương nhấp nháy nhẹ, needs_you vàng, done xanh lá flash 5s, error đỏ, idle xám.
  - Tray/menubar icon với số session busy; click mở/ẩn widget.
  - Notification OS khi done / needs_you / error (macOS: Notification API của Electron;
    Linux: notify-send fallback). Âm thanh tuỳ chọn, tắt được.
  - Ẩn tự động session idle quá N phút (mặc định 30, chỉnh được).

ETA:
  - Lưu lịch sử mỗi turn busy đã hoàn thành: {project, sessionId, startedAt, endedAt, durationMs,
    toolCount} vào SQLite ở ~/.config/jakwatcher/history.db.
  - ETA của turn đang chạy = p50 và p90 duration các turn trước của cùng project
    (fallback: toàn bộ project). Hiển thị "~4m (thường 2–9m)". Dưới 3 mẫu hiển thị "—".
  - Khi elapsed vượt p90 → hiển thị "lâu hơn thường lệ", không đổi sang màu lỗi.

KỸ THUẬT:
  - Monorepo: packages/core (không phụ thuộc Electron, export EventEmitter các session state),
    packages/tui (chạy `jakwatcher --tui` trong terminal, dùng ink), packages/app (Electron).
  - Tail transcript theo byte offset + fs.watch (macOS FSEvents / Linux inotify), debounce 200ms;
    không bao giờ đọc lại toàn file. Poll registry 1s. CPU idle < 1%.
  - Adapter layer cho registry: nếu không parse được, fallback busy = transcript mtime đổi trong 5s.
  - Linux xác nhận pid qua /proc; macOS chỉ dùng process.kill(pid,0); không gọi lsof định kỳ.
  - Chỉ đọc metadata; không lưu, không hiển thị nội dung text/thinking/tool input.
  - Unit test state machine với fixture jsonl thật (ẩn danh), test ETA với dữ liệu giả.
  - Build: electron-builder cho dmg (arm64+x64) và AppImage/deb. README có hướng dẫn cài + bật hook.
Làm theo thứ tự: core → tui (chạy thử với session thật trên máy) → Electron → packaging.
```

## 6. PROMPT NEGATIVE (những điều KHÔNG làm)

```
KHÔNG:
- Không vẽ progress bar % hay "x/y bước": không có tổng số bước để tính, mọi con số sẽ là bịa.
- Không coi Stop hook = done nếu message cuối là câu hỏi / AskUserQuestion / permission prompt;
  đó là needs_you.
- Không coi "idle" = "task thành công"; chỉ báo "Claude đã dừng và chờ bạn".
- Không lấy tổng thời gian session hay cost làm ETA cho turn.
- Không tính message isSidechain / subagent vào turn của session chính.
- Không đọc lại toàn bộ file .jsonl mỗi lần poll; không parse nội dung text/thinking để hiển thị.
- Không gửi bất kỳ dữ liệu nào ra khỏi máy; không telemetry, không analytics, không cloud.
- Không tự sửa ~/.claude/settings.json; chỉ in snippet cho user tự dán.
- Không phụ thuộc duy nhất vào hooks (có thể chưa bật) hay duy nhất vào /proc (macOS không có).
- Không dùng unix socket /run/user/<uid>/cc-socks/*.sock: giao thức nội bộ.
- Không poll ps/lsof dưới 1s; không spawn lsof trên macOS theo chu kỳ.
- Không kill, restart, gửi input hay can thiệp vào process claude. Chỉ đọc.
- Không build 2 codebase native riêng (Swift + GTK); không dùng Tauri trừ khi được yêu cầu.
- Không làm dashboard full-screen nhiều tab; đây là widget mini 1 màn hình.
- Không đổi tên session tự động; dùng field name trong registry.
- Không hard-code đường dẫn /home/feng; dùng os.homedir() và XDG/Library paths.
- Không crash khi registry thay đổi format ở bản Claude Code mới; log cảnh báo và fallback.
```
