import { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, clipboard, nativeImage, screen } from 'electron';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { Watcher, formatDuration, hookSettingsSnippet, ELEVATED_FLAG } from '@jakwatcher/core';
import type { SessionSnapshot, TurnEndedEvent } from '@jakwatcher/core';
import { ConfigStore } from './config';
import { trayIcon } from './icon';
import { Updater, kindLabel } from './updater';
import { installShellExt, isGnome, refreshShellExtIfOutdated, shellExtStatus, shellFocus, type ShellExtStatus } from './gnome';
import { BannerQueue } from './banners';
import { isElevated, isLaunchAtLoginEnabled, launchCommand, relaunchElevated, setLaunchAtLogin, waitForParentExit } from './autostart';
import { startCopy } from './relaunch';
import type { UpdateState } from './updater';

// Stable WM_CLASS / app name in dev and packaged builds, so the desktop entry (and its dock icon) matches the windows.
app.setName('jakwatcher');
// Windows toasts are attributed to an AppUserModelID; it must match the installer's (electron-builder uses appId).
if (process.platform === 'win32') app.setAppUserModelId('me.tabtab.jakwatcher');
const cfg = new ConfigStore();

// Wayland has no always-on-top protocol (GNOME/Mutter ignores it). Run through XWayland so the
// pin actually works. Override with JAKWATCHER_WAYLAND=1 if you prefer native Wayland.
// The ozone switch is consumed before main.js runs, so appendSwitch is too late: relaunch once with it on the command line.
const needsX11 = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY && !process.env.JAKWATCHER_WAYLAND
  && !process.env.JAKWATCHER_RELAUNCHED && !process.argv.some(a => a.startsWith('--ozone-platform'));
if (needsX11) {
  process.env.JAKWATCHER_RELAUNCHED = '1';
  const args = [...process.argv.slice(1), '--ozone-platform=x11'];
  // Inside an AppImage our binary lives in a FUSE mount (or temp extraction) that disappears when this process
  // exits, so the relaunch must start the .AppImage file itself.
  startCopy(process.env.APPIMAGE || process.execPath, args);
  app.exit(0);
}

let win: BrowserWindow | undefined;
let bubble: BrowserWindow | undefined;
let speech: BrowserWindow | undefined;
const SPEECH_W = 300;
const prevStates = new Map<string, string>();
const APP_ICON = path.join(__dirname, '..', 'build', 'icon.png');
let positioning = false;        // true while we move the panel programmatically
let hoverTimer: NodeJS.Timeout | undefined;
let tray: Tray | undefined;
let drag: { win: BrowserWindow; offX: number; offY: number; timer: NodeJS.Timeout; started: number } | undefined;
const BUBBLE = 52;
let watcher: Watcher;
let updater: Updater | undefined;
let lastUpdateStatus = '';
const UPDATE_CHECK_EVERY_MS = 6 * 3_600_000;
let lastTrayState = '';

if (!needsX11 && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { win?.show(); win?.focus(); });

function createWindow(): BrowserWindow {
  const b = cfg.data.bounds;
  const w = new BrowserWindow({
    width: b?.width ?? 440, height: b?.height ?? 360, x: b?.x, y: b?.y,
    minWidth: 340, minHeight: 160,
    frame: false, transparent: false, resizable: true, skipTaskbar: true, hasShadow: true,
    alwaysOnTop: cfg.data.alwaysOnTop, show: false, icon: APP_ICON,
    backgroundColor: '#0f1116',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  if (b && !screen.getDisplayMatching(b)) w.center();
  applyPin(w, cfg.data.alwaysOnTop);
  w.setOpacity(cfg.data.opacity);
  w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (cfg.data.startExpanded || process.argv.includes('--expanded')) { let done = false; const go = () => { if (!done) { done = true; showPanel(); } }; w.once('ready-to-show', go); setTimeout(go, 2000); }
  const saveBounds = () => {
    if (w.isDestroyed()) return;
    cfg.set('bounds', w.getBounds());
    if (!positioning && bubble) { const bb = bubble.getBounds(); const pb = w.getBounds(); cfg.set('panelOffset', { dx: pb.x - bb.x, dy: pb.y - bb.y }); }
  };
  w.on('moved', saveBounds); w.on('resized', saveBounds);
  // Tell the panel itself too: it skips its per-second re-render while hidden.
  w.on('show', () => sendConfig(true)); w.on('hide', () => sendConfig(false));
  w.on('close', (e) => { if (!quitting) { e.preventDefault(); w.hide(); } });
  return w;
}
let quitting = false;

function applyPin(w: BrowserWindow, pinned: boolean): void {
  w.setAlwaysOnTop(pinned, 'floating', 1);
  w.setVisibleOnAllWorkspaces(pinned, { visibleOnFullScreen: true });
  if (process.platform === 'darwin') w.setFullScreenable(false);
}

function createBubble(): BrowserWindow {
  const wa = screen.getPrimaryDisplay().workArea;
  const pos = cfg.data.bubblePos ?? { x: wa.x + wa.width - BUBBLE - 16, y: wa.y + Math.round(wa.height * 0.25) };
  const b = new BrowserWindow({
    width: BUBBLE, height: BUBBLE, x: pos.x, y: pos.y, title: 'JakWatcher',
    frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: false, hasShadow: false,
    alwaysOnTop: true, show: false, backgroundColor: '#00000000', minimizable: false, maximizable: false, fullscreenable: false, icon: APP_ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  b.setAlwaysOnTop(true, 'screen-saver', 2);
  b.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const dbg = (m: string) => { if (process.env.JAKWATCHER_DEBUG) console.error('[bubble]', m); };
  b.webContents.on('did-fail-load', (_e, code, desc) => console.error('[bubble] load failed', code, desc));
  b.webContents.on('render-process-gone', (_e, d) => console.error('[bubble] renderer gone', d.reason));
  b.webContents.on('console-message', (_e, _l, msg) => dbg('console: ' + msg));
  b.webContents.once('did-finish-load', () => dbg('did-finish-load'));
  b.loadFile(path.join(__dirname, '..', 'renderer', 'bubble.html'));
  // ready-to-show is not guaranteed for transparent windows on every compositor: show after a short grace anyway.
  let shown = false;
  const reveal = (why: string) => { if (shown || b.isDestroyed()) return; shown = true; dbg('show (' + why + ')'); b.show(); };
  b.once('ready-to-show', () => reveal('ready-to-show'));
  setTimeout(() => reveal('timeout'), 1500);
  b.on('moved', () => { if (!b.isDestroyed()) { const [x, y] = b.getPosition(); cfg.set('bubblePos', { x, y }); } });
  b.on('close', (e) => { if (!quitting) e.preventDefault(); });
  return b;
}

/** canFocus: a click jumps to the session's window. canDismiss: offer "seen" for a session left waiting by its last turn. */
interface SpeechMsg { kind: 'done' | 'needs_you' | 'error' | 'info'; title: string; body?: string; sub?: string; project?: string; cwd?: string; sessionId?: string; ttl?: number; id?: string; sticky?: boolean; canFocus?: boolean; canDismiss?: boolean }

function createSpeech(): BrowserWindow {
  const w = new BrowserWindow({
    width: SPEECH_W, height: 90, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, show: false, focusable: false, backgroundColor: '#00000000', minimizable: false, maximizable: false, fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver', 3);
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.loadFile(path.join(__dirname, '..', 'renderer', 'speech.html'));
  w.on('close', (e) => { if (!quitting) e.preventDefault(); });
  return w;
}

/** Comic-style callout beside the bubble: tail points at the bubble, stacked on the side with more room. */
function placeSpeech(height?: number): 'left' | 'right' {
  if (!speech || !bubble) return 'right';
  const bb = bubble.getBounds();
  const wa = screen.getDisplayMatching(bb).workArea;
  const h = height ?? speech.getBounds().height;
  const onRight = bb.x + bb.width / 2 > wa.x + wa.width / 2;
  const gap = 2;
  let x = onRight ? bb.x - gap - SPEECH_W : bb.x + bb.width + gap;
  let y = bb.y + bb.height / 2 - h / 2;
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - SPEECH_W));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - h));
  speech.setBounds({ x: Math.round(x), y: Math.round(y), width: SPEECH_W, height: Math.round(h) }, false);
  return onRight ? 'right' : 'left'; // side the tail is on
}

function showSpeech(m: SpeechMsg): void {
  if (!cfg.data.speech || !bubble) return;
  if (!speech || speech.isDestroyed()) speech = createSpeech();
  const send = () => {
    const side = placeSpeech();
    speech!.webContents.send('speech', { ...m, side });
    if (!speech!.isVisible()) speech!.showInactive();
  };
  if (speech.webContents.isLoading()) speech.webContents.once('did-finish-load', send); else send();
}

function panelVisible(): boolean { return !!win && !win.isDestroyed() && win.isVisible(); }

/** Place the panel beside the bubble (left if the bubble sits on the right half, else right), clamped to the work area. */
function anchorPanel(): void {
  if (!win || !bubble) return;
  const bb = bubble.getBounds();
  const wa = screen.getDisplayMatching(bb).workArea;
  const pb = win.getBounds();
  const gap = 8;
  let x: number, y: number;
  const off = cfg.data.panelOffset;
  if (off) { x = bb.x + off.dx; y = bb.y + off.dy; }   // where the user last left it, relative to the bubble
  else { x = bb.x + bb.width / 2 > wa.x + wa.width / 2 ? bb.x - gap - pb.width : bb.x + bb.width + gap; y = bb.y; }
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - pb.width));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - pb.height));
  positioning = true;
  win.setPosition(Math.round(x), Math.round(y), false);
  setTimeout(() => { positioning = false; }, 300);
}

/** Bring the window that hosts a session to the front. VS Code reuses the window already open on that folder. */
let gnomeJump: ShellExtStatus | undefined;

/** Bring the session's window to the front. Resolves '' on success, else a message for the user. */
async function focusSession(s: SessionSnapshot): Promise<string> {
  // GNOME: the shell extension raises any window instantly, Wayland or not, VS Code or terminal.
  if (process.platform === 'linux' && gnomeJump !== 'missing') {
    const r = await shellFocus(s.pid, s.cwd);
    if (r === 'ok') return '';
  }
  const err = await focusSessionFallback(s);
  if (err && isGnome() && gnomeJump !== 'active') return err + '. Cài "Nhảy cửa sổ tức thì" trong Cài đặt để sửa';
  return err;
}

async function focusById(sessionId: unknown): Promise<string> {
  const s = watcher.snapshot().find(x => x.sessionId === sessionId);
  return s ? focusSession(s) : 'Session không còn';
}

function focusSessionFallback(s: SessionSnapshot): Promise<string> {
  return new Promise((resolve) => {
    const isVscode = s.entrypoint === 'claude-vscode';
    if (isVscode) {
      const editors = process.platform === 'darwin'
        ? [['open', ['-a', 'Visual Studio Code', s.cwd]], ['open', ['-a', 'Cursor', s.cwd]]]
        : [['code', [s.cwd]], ['cursor', [s.cwd]], ['code-insiders', [s.cwd]], ['windsurf', [s.cwd]]];
      const win32 = process.platform === 'win32';
      const tryNext = (i: number) => {
        if (i >= editors.length) return resolve('Không tìm thấy editor (code/cursor) trong PATH');
        const [cmd, args] = editors[i] as [string, string[]];
        if (win32) {
          // The editor launchers are .cmd shims, which only start through cmd; quote the path ourselves. A missing
          // editor is then not a spawn error but a non-zero exit ("not recognized"), and the shim exits right after
          // handing the folder to the editor, so wait for the exit code.
          const child = spawn(cmd, args.map(a => `"${a.replace(/"/g, '')}"`), { stdio: 'ignore', shell: true, windowsHide: true });
          child.on('error', () => tryNext(i + 1));
          child.on('exit', (code) => (code === 0 ? resolve('') : tryNext(i + 1)));
          return;
        }
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
        child.on('error', () => tryNext(i + 1));
        child.on('spawn', () => { child.unref(); resolve(''); });
      };
      return tryNext(0);
    }
    // CLI session: find a terminal window whose title mentions the project (X11 only on Linux).
    const needle = s.project;
    if (process.platform === 'darwin') {
      const script = `set apps to {"iTerm2", "Terminal", "Ghostty", "kitty", "Alacritty", "WezTerm", "Warp"}
tell application "System Events"
  repeat with a in apps
    if exists process a then
      tell process a
        repeat with w in windows
          if name of w contains "${needle.replace(/"/g, '')}" then
            set frontmost to true
            perform action "AXRaise" of w
            return "ok"
          end if
        end repeat
      end tell
    end if
  end repeat
end tell
return "none"`;
      execFile('osascript', ['-e', script], (err, out) => resolve(!err && String(out).trim() === 'ok' ? '' : 'Không tìm thấy cửa sổ terminal có tên chứa "' + needle + '"'));
      return;
    }
    if (process.platform === 'win32') {
      // First top-level window whose title contains the project name (Windows Terminal, conhost, VS Code...).
      // Windows may refuse to steal focus and flash the taskbar button instead; that still points the user at it.
      const lit = `'${needle.replace(/'/g, "''")}'`;
      const ps = `$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle.Contains(${lit}) } | Select-Object -First 1
if ($p) { [void](New-Object -ComObject WScript.Shell).AppActivate($p.Id); 'ok' } else { 'none' }`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err, out) =>
        resolve(!err && String(out).trim() === 'ok' ? '' : 'Không tìm thấy cửa sổ terminal có tên chứa "' + needle + '"'));
      return;
    }
    execFile('wmctrl', ['-a', needle], (err) => {
      if (!err) return resolve('');
      execFile('xdotool', ['search', '--name', needle, 'windowactivate'], (err2) => {
        resolve(err2 ? 'Không tìm thấy cửa sổ terminal có tên chứa "' + needle + '" (Wayland không cho phép kích hoạt cửa sổ từ ngoài)' : '');
      });
    });
  });
}

function hoverSpeech(show: boolean): void {
  clearTimeout(hoverTimer);
  if (!show) { speech?.webContents.send('speech', { remove: 'hover' }); return; }
  hoverTimer = setTimeout(() => {
    const live = watcher.snapshot().filter(x => x.state !== 'ended');
    const busy = live.filter(x => x.state === 'busy' || x.state === 'needs_you');
    const lines = busy.slice(0, 4).map(x => `${x.state === 'needs_you' ? '◆' : '●'} ${x.project} · ${x.name}${x.turnStartedAt ? ' · ' + formatDuration(Date.now() - x.turnStartedAt) : ''}`);
    showSpeech({ kind: 'info', id: 'hover', sticky: true, title: busy.length ? `${busy.length} đang chạy` : 'Tất cả rảnh',
      body: lines.join('\n') || `${live.length} session đang mở, không có việc đang chạy`, sub: 'click bubble để mở panel' });
  }, 350);
}

/**
 * An unpinned panel can be open yet covered by other windows (or be on another workspace), which the OS still calls
 * visible. It counts as "in front" from the moment it gets the focus until the focus leaves the app; the delay lets
 * a click on the bubble or the tray icon, which takes the focus from the panel, still find it in front.
 */
let panelFront = false;
function trackPanelFront(w: BrowserWindow): void {
  w.on('focus', () => { panelFront = true; });
  app.on('browser-window-blur', () => { setTimeout(() => { if (!BrowserWindow.getFocusedWindow()) panelFront = false; }, 500); });
}
function panelCovered(): boolean { return panelVisible() && !cfg.data.alwaysOnTop && !panelFront; }

function showPanel(): void {
  if (!win) return;
  if (panelCovered()) win.hide();   // mapping it again brings it to the front, on the current workspace
  if (process.env.JAKWATCHER_DEBUG) console.error('[panel] show from:', new Error().stack?.split('\n').slice(2, 5).join(' | '));
  anchorPanel();
  win.show(); win.focus();
  bubble?.webContents.send('config', { ...cfg.data, panelOpen: true });
}
function hidePanel(): void {
  win?.hide();
  bubble?.webContents.send('config', { ...cfg.data, panelOpen: false });
}
function togglePanel(): boolean { if (panelVisible() && !panelCovered()) { hidePanel(); return false; } showPanel(); return true; }

function startDrag(target: BrowserWindow): void {
  stopDrag();
  const c = screen.getCursorScreenPoint();
  const b = target.getBounds();
  const timer = setInterval(() => {
    if (target.isDestroyed()) return stopDrag();
    const p = screen.getCursorScreenPoint();
    target.setPosition(p.x - drag!.offX, p.y - drag!.offY, false);
    if (Date.now() - drag!.started > 30_000) stopDrag(); // safety: never drag forever
  }, 16);
  drag = { win: target, offX: c.x - b.x, offY: c.y - b.y, timer, started: Date.now() };
}
function stopDrag(): void {
  if (!drag) return;
  clearInterval(drag.timer);
  const d = drag; drag = undefined;
  if (!d.win.isDestroyed()) { const [x, y] = d.win.getPosition(); if (d.win === bubble) cfg.set('bubblePos', { x, y }); }
  if (d.win === bubble && speech?.isVisible()) { const side = placeSpeech(); speech.webContents.send('speech', { side }); }
}

function sendConfig(panelOpen: boolean = panelVisible()): void {
  const data = { ...cfg.data, panelOpen, platform: process.platform, elevated: isElevated(), gnomeJump };
  win?.webContents.send('config', data);
  bubble?.webContents.send('config', data);
}
function sendSnapshot(s: SessionSnapshot[]): void {
  for (const x of s) {
    const prev = prevStates.get(x.sessionId);
    if (prev !== undefined && prev !== 'needs_you' && x.state === 'needs_you' && x.turnStartedAt) {
      // a permission prompt or a question dialog in the middle of a turn (turn-ended covers the end-of-turn case)
      const permission = x.detail === 'permission';
      const sub = permission ? 'Claude đang chờ bạn cho phép một tool' : 'Claude đang chờ bạn chọn câu trả lời';
      showSpeech({ kind: 'needs_you', title: permission ? 'Cần permission' : 'Đang hỏi bạn', body: x.name, sub, project: x.project, cwd: x.cwd, sessionId: x.sessionId, canFocus: true });
      notify(`◆ ${x.project}: cần bạn`, `${x.name} · ${sub}`, true, x.sessionId);
    }
    prevStates.set(x.sessionId, x.state);
  }
  for (const k of [...prevStates.keys()]) if (!s.some(x => x.sessionId === k)) prevStates.delete(k);
  if (win && !win.isDestroyed()) win.webContents.send('snapshot', s);
  if (bubble && !bubble.isDestroyed()) bubble.webContents.send('snapshot', s);
  updateTray(s);
}

function overallState(s: SessionSnapshot[]): string {
  if (s.some(x => x.state === 'needs_you')) return 'needs_you';
  if (s.some(x => x.state === 'error')) return 'error';
  if (s.some(x => x.state === 'busy')) return 'busy';
  return 'idle';
}

function updateTray(s: SessionSnapshot[]): void {
  if (!tray) return;
  const st = overallState(s);
  const busy = s.filter(x => x.state === 'busy').length;
  const needs = s.filter(x => x.state === 'needs_you').length;
  const key = `${st}:${busy}:${needs}`;
  if (key === lastTrayState) return;
  lastTrayState = key;
  trayIcon(st, m => console.error('[tray]', m)).then(img => tray?.setImage(img)).catch(() => {});
  const title = needs ? `${needs}!` : busy ? `${busy}` : '';
  if (process.platform === 'darwin') tray.setTitle(title ? ` ${title}` : '');
  tray.setToolTip(`JakWatcher — ${busy} busy${needs ? `, ${needs} need you` : ''}`);
}

const shownNotifications = new Set<Notification>();   // a collected Notification object loses its click handler
const banners = new BannerQueue();

/** System notification. A click jumps to the session's window, or opens the panel when there is none to jump to. */
function notify(title: string, body: string, urgent = false, sessionId?: string): void {
  if (!cfg.data.notifications) return;
  if (Notification.isSupported()) {
    const n = new Notification({ title, body, silent: !cfg.data.sound, urgency: urgent ? 'critical' : 'normal' });
    n.on('click', () => {
      shownNotifications.delete(n);
      banners.gone(n);
      if (!sessionId) { showPanel(); return; }
      void focusById(sessionId).then(err => { if (err) showPanel(); });
    });
    n.on('close', () => { shownNotifications.delete(n); banners.gone(n); });
    shownNotifications.add(n);
    if (shownNotifications.size > 50) shownNotifications.delete(shownNotifications.values().next().value!);
    if (process.platform === 'linux') banners.add(n); else n.show();
  } else if (process.platform === 'linux') {
    execFile('notify-send', ['-a', 'JakWatcher', '-t', '5000', ...(urgent ? ['-u', 'critical'] : []), title, body], () => {});
  }
  if (cfg.data.sound) shell.beep();
}

function updateMenuItems(): Electron.MenuItemConstructorOptions[] {
  const s = updater?.state;
  const items: Electron.MenuItemConstructorOptions[] = [{ label: `JakWatcher v${app.getVersion()}${s ? ` (${kindLabel(s.kind)})` : ''}`, enabled: false }];
  if (s?.status === 'available') items.push({ label: `Cập nhật lên v${s.latest}…`, click: () => { showPanel(); void updater?.install(); } });
  else if (s?.status === 'downloading' || s?.status === 'installing') items.push({ label: 'Đang cập nhật…', enabled: false });
  else items.push({ label: 'Kiểm tra cập nhật', click: () => { void updater?.check(); } });
  return items;
}

function onUpdateState(s: UpdateState): void {
  win?.webContents.send('update', s);
  if (s.status === lastUpdateStatus) return;      // progress ticks: panel only
  lastUpdateStatus = s.status;
  tray?.setContextMenu(buildTrayMenu());
  if (s.status === 'available' && s.latest && cfg.data.notifiedVersion !== s.latest) {
    cfg.set('notifiedVersion', s.latest);         // announce each release once, not every 6 hours
    showSpeech({ kind: 'info', id: 'update', title: `Có bản mới v${s.latest}`, body: `Đang dùng v${s.current}`, sub: 'click để mở panel và cập nhật', ttl: 20_000 });
    notify('JakWatcher: có bản mới', `v${s.latest} đã có (đang dùng v${s.current}). Mở panel → Cài đặt để cập nhật.`);
  }
}

function onTurnEnded(e: TurnEndedEvent): void {
  const { session, turn } = e;
  if (turn.kind === 'interrupted') return; // the user stopped it themselves
  if (turn.durationMs < 2000 && turn.toolCount === 0) return; // trivial reply, not worth a notification
  const dur = formatDuration(turn.durationMs);
  const base = { project: session.project, cwd: session.cwd, sessionId: session.sessionId, body: session.name, canFocus: true };
  const sid = session.sessionId;
  if (turn.kind === 'done') {
    const bg = session.backgroundTasks;   // e.g. a build Claude will report on later: do not call it finished
    const tail = `${dur} · ${turn.toolCount} tools`;
    showSpeech({ ...base, kind: bg ? 'info' : 'done', title: bg ? `Còn ${bg} việc nền` : 'Xong rồi', sub: tail });
    notify(bg ? `… ${session.project}: còn ${bg} việc nền` : `✓ ${session.project}: xong`, `${session.name} · ${tail}`, false, sid);
  } else if (turn.kind === 'needs_you') {
    showSpeech({ ...base, canDismiss: true, kind: 'needs_you', title: session.detail === 'permission' ? 'Cần permission' : 'Đang hỏi bạn', sub: `sau ${dur} · ${turn.toolCount} tools` });
    notify(`◆ ${session.project}: cần bạn`, `${session.name} · ${session.detail} · ${dur}`, true, sid);
  } else {
    showSpeech({ ...base, canDismiss: true, kind: 'error', title: 'Lỗi API', sub: `sau ${dur}` });
    notify(`✖ ${session.project}: lỗi`, `${session.name} · ${dur}`, true, sid);
  }
}

// ---------------------------------------------------------------- launch at login / run as admin

/** Short status message: in the speech bubble, or as a system notification when the bubble is turned off. */
function tell(title: string, body = ''): void {
  if (cfg.data.speech && bubble) showSpeech({ kind: 'info', id: 'autostart', title, body, ttl: 8000 });
  else notify(title, body);
}

function settingsChanged(): void { tray?.setContextMenu(buildTrayMenu()); sendConfig(); }

let autostartBusy = false;
async function toggleLaunchAtLogin(on: boolean): Promise<boolean> {
  if (autostartBusy) { settingsChanged(); return false; }
  autostartBusy = true;
  try {
    const admin = process.platform === 'win32' && cfg.data.runAsAdmin;
    const r = await setLaunchAtLogin(on, admin, !!cfg.data.adminTask);
    if (r.ok) {
      cfg.data.launchAtLogin = on;
      cfg.data.adminTask = on && admin;
      cfg.data.autostartExe = on ? launchCommand().exe : undefined;
      cfg.save();
    }
    if (r.message) tell(r.ok ? 'Chạy khi khởi động máy' : 'Không đổi được', r.message);
    return r.ok;
  } finally { autostartBusy = false; settingsChanged(); }
}

/** Give up the single-instance lock so an elevated copy can take it, run fn, and take it back if we stay. */
async function withoutLock<T>(fn: () => Promise<T>, stay: (r: T) => boolean): Promise<T> {
  app.releaseSingleInstanceLock();
  const r = await fn();
  if (stay(r) && !app.requestSingleInstanceLock()) { quitting = true; app.quit(); }
  return r;
}

function exitForElevatedCopy(): void {
  quitting = true;
  watcher?.stop();
  cfg.save();
  app.exit(0);
}

async function toggleRunAsAdmin(on: boolean): Promise<void> {
  if (process.platform !== 'win32' || autostartBusy) { settingsChanged(); return; }
  if (on) {
    cfg.set('runAsAdmin', true);
    if (isElevated()) {
      // Already elevated: only the autostart mechanism changes (Run key -> logon task).
      if (cfg.data.launchAtLogin) await toggleLaunchAtLogin(true);
      settingsChanged();
      return;
    }
    autostartBusy = true;
    // The elevated copy switches autostart to the logon task itself when it starts (see syncAutostart).
    const started = await withoutLock(() => relaunchElevated(), ok => !ok);
    autostartBusy = false;
    if (started) { exitForElevatedCopy(); return; }
    cfg.set('runAsAdmin', false);
    tell('Chưa có quyền admin', 'Bạn đã huỷ hộp thoại UAC');
    settingsChanged();
    return;
  }
  cfg.set('runAsAdmin', false);
  if (cfg.data.launchAtLogin || cfg.data.adminTask) await toggleLaunchAtLogin(cfg.data.launchAtLogin);
  if (isElevated()) tell('Đã tắt quyền admin', 'Từ lần mở sau JakWatcher chạy với quyền thường');
  settingsChanged();
}

/**
 * Startup: elevate if asked to (Windows), then reconcile the autostart state with the OS and re-point the entry
 * if the program it starts was moved or deleted (e.g. an AppImage or portable exe moved to another folder).
 * Returns false when this process is handing over to an elevated copy and must not continue.
 */
async function syncStartup(): Promise<boolean> {
  const win32 = process.platform === 'win32';
  if (win32 && cfg.data.runAsAdmin && !isElevated() && !process.argv.includes(ELEVATED_FLAG) && !process.argv.includes('--smoke')) {
    const started = await withoutLock(() => relaunchElevated(), ok => !ok);
    if (started) { exitForElevatedCopy(); return false; }
    setTimeout(() => tell('Đang chạy quyền thường', 'Hộp thoại UAC đã bị huỷ'), 3000);
  }
  await waitForParentExit();

  if (win32 && cfg.data.runAsAdmin) {
    // The logon task may not be readable without admin rights, so the config is trusted for it.
    const wantTask = cfg.data.launchAtLogin;
    const stale = !!cfg.data.autostartExe && !fs.existsSync(cfg.data.autostartExe);
    if (wantTask && isElevated() && (!cfg.data.adminTask || stale)) await toggleLaunchAtLogin(true);
    return true;
  }
  const on = isLaunchAtLoginEnabled();
  if (on !== cfg.data.launchAtLogin) cfg.set('launchAtLogin', on);
  if (on && (!cfg.data.autostartExe || !fs.existsSync(cfg.data.autostartExe)) && launchCommand().exe !== cfg.data.autostartExe) {
    await toggleLaunchAtLogin(true);
  }
  return true;
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    { label: 'Mở / đóng panel', click: () => togglePanel() },
    { label: 'Hiện bubble', click: () => { bubble?.show(); } },
    { label: 'Mở panel khi khởi động', type: 'checkbox', checked: cfg.data.startExpanded, click: (m) => { cfg.set('startExpanded', m.checked); } },
    { label: 'Chạy khi khởi động máy', type: 'checkbox', checked: cfg.data.launchAtLogin, click: (m) => { void toggleLaunchAtLogin(m.checked); } },
    ...(process.platform === 'win32'
      ? [{ label: 'Chạy với quyền admin', type: 'checkbox' as const, checked: cfg.data.runAsAdmin, click: (m: Electron.MenuItem) => { void toggleRunAsAdmin(m.checked); } }]
      : []),
    { label: 'Ghim trên cùng', type: 'checkbox', checked: cfg.data.alwaysOnTop, click: (m) => { cfg.set('alwaysOnTop', m.checked); if (win) applyPin(win, m.checked); sendConfig(); } },
    { label: 'Hộp thoại cạnh bubble', type: 'checkbox', checked: cfg.data.speech, click: (m) => { cfg.set('speech', m.checked); sendConfig(); } },
    { label: 'Thông báo hệ thống', type: 'checkbox', checked: cfg.data.notifications, click: (m) => { cfg.set('notifications', m.checked); sendConfig(); } },
    { label: 'Âm thanh', type: 'checkbox', checked: cfg.data.sound, click: (m) => { cfg.set('sound', m.checked); sendConfig(); } },
    { type: 'separator' },
    { label: 'Copy hook snippet (settings.json)', click: () => { clipboard.writeText(JSON.stringify(hookSettingsSnippet(cfg.data.hookPort), null, 2)); notify('JakWatcher', 'Đã copy khối "hooks" vào clipboard. Dán vào ~/.claude/settings.json'); } },
    { label: 'Mở thư mục dữ liệu', click: () => shell.openPath(watcher.opts.dataDir) },
    { type: 'separator' },
    ...updateMenuItems(),
    { type: 'separator' },
    { label: 'Thoát', click: () => { quitting = true; app.quit(); } },
  ]);
}

ipcMain.handle('ready', () => { sendConfig(); return watcher.snapshot(); });
ipcMain.handle('action', async (_e, name: string, payload: any) => {
  switch (name) {
    case 'pin': cfg.set('alwaysOnTop', !!payload); if (win) applyPin(win, !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'opacity': { const v = Math.min(1, Math.max(0.3, Number(payload) || 1)); cfg.set('opacity', v); win?.setOpacity(v); break; }
    case 'hideIdle': cfg.set('hideIdleMinutes', Math.max(0, Number(payload) || 0)); break;
    case 'compact': cfg.set('compact', !!payload); break;
    case 'notifications': cfg.set('notifications', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'hide': hidePanel(); break;
    case 'togglePanel': { const v = togglePanel(); sendConfig(); return v; }
    case 'dragStart': if (payload === 'bubble' && bubble) startDrag(bubble); else if (win) startDrag(win); break;
    case 'dragEnd': stopDrag(); break;
    case 'bubbleMenu': tray?.popUpContextMenu?.(buildTrayMenu()); break;
    case 'sound': cfg.set('sound', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'quit': quitting = true; app.quit(); break;
    case 'openCwd': if (typeof payload === 'string') shell.openPath(payload); break;
    case 'copy': if (typeof payload === 'string') clipboard.writeText(payload); break;
    case 'hookSnippet': clipboard.writeText(JSON.stringify(hookSettingsSnippet(cfg.data.hookPort), null, 2)); break;
    case 'history': return watcher.history.all().slice(-200);
    case 'speechFit': if (speech && typeof payload === 'number') placeSpeech(Math.max(60, Math.min(400, payload))); break;
    case 'speechEmpty': speech?.hide(); break;
    case 'speechClick': showPanel(); break;
    case 'focus': return focusById(payload);
    case 'dismiss': return watcher.dismiss(String(payload));
    case 'hover': hoverSpeech(!!payload); break;
    case 'startExpanded': cfg.set('startExpanded', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'speech': cfg.set('speech', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'version': return app.getVersion();
    case 'update': return updater?.state;
    case 'updateCheck': return updater?.check();
    case 'updateInstall': return updater?.install();
    case 'updatePage': updater?.openPage(); break;
    case 'launchAtLogin': return toggleLaunchAtLogin(!!payload);
    case 'installShellExt': {
      const r = await installShellExt();
      gnomeJump = await shellExtStatus();
      tell(r.ok ? 'Nhảy cửa sổ tức thì' : 'Không cài được', r.message);
      sendConfig();
      return r;
    }
    case 'runAsAdmin': await toggleRunAsAdmin(!!payload); break;
    case 'checkUpdates': cfg.set('checkUpdates', !!payload); if (payload) void updater?.check(); break;
    case 'fitHeight': {
      if (win && typeof payload === 'number') {
        const b = win.getBounds();
        const maxH = screen.getDisplayMatching(b).workArea.height - 40;
        const h = Math.max(120, Math.min(maxH, Math.round(payload)));
        if (Math.abs(h - b.height) > 4) win.setSize(b.width, h, false);
      }
      return;
    }
  }
  sendConfig();
  return cfg.data;
});

app.whenReady().then(async () => {
  if (!await syncStartup()) return;
  if (isGnome()) { refreshShellExtIfOutdated(); void shellExtStatus().then(st => { gnomeJump = st; sendConfig(); }); }
  if (process.platform === 'darwin') { app.dock?.setIcon(APP_ICON); app.dock?.hide(); }
  watcher = new Watcher({ hookPort: cfg.data.hookPort });
  watcher.on('log', (m) => console.error('[watcher]', m));
  watcher.on('update', sendSnapshot);
  watcher.on('turn-ended', onTurnEnded);
  await watcher.start();
  if (!watcher.hookServerActive) console.error(`[watcher] hook receiver not listening on ${cfg.data.hookPort}`);

  // Never block startup on the SVG rasterizer: windows first, tray image when ready.
  tray = new Tray(nativeImage.createEmpty());
  trayIcon('idle', m => console.error('[tray]', m)).then(img => { tray?.setImage(img); console.error('[tray] icon ready'); }).catch(e => console.error('[tray]', e.message));
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => togglePanel());
  win = createWindow();
  trackPanelFront(win);
  bubble = createBubble();
  speech = createSpeech();
  updater = new Updater(onUpdateState, () => { watcher.stop(); cfg.save(); });
  // First check a little after startup (not while the windows are still coming up), then every few hours.
  setTimeout(() => { if (cfg.data.checkUpdates) void updater?.check(); }, 15_000);
  setInterval(() => { if (cfg.data.checkUpdates) void updater?.check(); }, UPDATE_CHECK_EVERY_MS);

  if (process.argv.includes('--smoke')) {
    setTimeout(async () => {
      const shot = process.env.SMOKE_SHOT;
      if (shot && win) {
        showPanel();
        await new Promise(r => setTimeout(r, 800));
        const fs = require('node:fs');
        const snap = async (suffix: string) => { await new Promise(r => setTimeout(r, 500)); const i = await win!.webContents.capturePage(); fs.writeFileSync(shot.replace(/\.png$/, suffix + '.png'), i.toPNG()); };
        const img = await win.webContents.capturePage(); fs.writeFileSync(shot, img.toPNG());
        await win.webContents.executeJavaScript(`document.querySelector('.row .more')?.click()`); await snap('-detail');
        await win.webContents.executeJavaScript(`document.querySelector('.row .more')?.click(); document.querySelector('#compact').click()`); await snap('-compact');
        await win.webContents.executeJavaScript(`document.querySelector('#compact').click(); document.querySelector('nav button[data-tab=hist]').click()`); await snap('-hist');
        await win.webContents.executeJavaScript(`document.querySelector('nav button[data-tab=live]').click()`);
        await win.webContents.executeJavaScript(`document.querySelector('#gear').click()`); await snap('-settings');
        await win.webContents.executeJavaScript(`document.querySelector('#gear').click()`);
        if (bubble) { const bi = await bubble.webContents.capturePage(); require('node:fs').writeFileSync(shot.replace(/\.png$/, '-bubble.png'), bi.toPNG()); }
        showSpeech({ kind: 'done', title: 'Xong rồi', body: 'Endpoint BuySellVouchers qua Nexus', sub: '4m12s · 23 tools', project: 'pricing-engine' });
        showSpeech({ kind: 'needs_you', title: 'Cần permission', body: 'Landing page BYD VIG Đà Lạt', sub: 'Claude đang chờ bạn cho phép một tool', project: 'byd-vig-dalat', canFocus: true, canDismiss: true, sessionId: 'demo' });
        await new Promise(r => setTimeout(r, 900));
        if (speech) { const si = await speech.webContents.capturePage(); require('node:fs').writeFileSync(shot.replace(/\.png$/, '-speech.png'), si.toPNG()); }
      }
      console.log('SMOKE_OK sessions=' + watcher.snapshot().length + ' hooks=' + watcher.hookServerActive);
      quitting = true; app.quit(); setTimeout(() => app.exit(0), 1500);
    }, 4000);
  }
});

app.on('window-all-closed', () => { /* keep tray alive */ });
app.on('before-quit', () => { quitting = true; watcher?.stop(); });
app.on('activate', () => { bubble?.show(); });
