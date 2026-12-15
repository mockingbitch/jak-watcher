import { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, clipboard, nativeImage, screen } from 'electron';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { Watcher, formatDuration, hookSettingsSnippet } from '@jakwatcher/core';
import type { SessionSnapshot, TurnEndedEvent } from '@jakwatcher/core';
import { ConfigStore } from './config';
import { trayIcon } from './icon';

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
  app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE, args } : { args });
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

interface SpeechMsg { kind: 'done' | 'needs_you' | 'error' | 'info'; title: string; body?: string; sub?: string; project?: string; cwd?: string; sessionId?: string; ttl?: number; id?: string; sticky?: boolean; canFocus?: boolean }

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
function focusSession(s: SessionSnapshot): Promise<string> {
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

function showPanel(): void {
  if (!win) return;
  if (process.env.JAKWATCHER_DEBUG) console.error('[panel] show from:', new Error().stack?.split('\n').slice(2, 5).join(' | '));
  anchorPanel();
  win.show(); win.focus();
  bubble?.webContents.send('config', { ...cfg.data, panelOpen: true });
}
function hidePanel(): void {
  win?.hide();
  bubble?.webContents.send('config', { ...cfg.data, panelOpen: false });
}
function togglePanel(): boolean { if (panelVisible()) { hidePanel(); return false; } showPanel(); return true; }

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
  const data = { ...cfg.data, panelOpen };
  win?.webContents.send('config', data);
  bubble?.webContents.send('config', data);
}
function sendSnapshot(s: SessionSnapshot[]): void {
  for (const x of s) {
    const prev = prevStates.get(x.sessionId);
    if (prev !== undefined && prev !== 'needs_you' && x.state === 'needs_you' && x.turnStartedAt) {
      // permission prompt in the middle of a turn (turn-ended covers the end-of-turn case)
      showSpeech({ kind: 'needs_you', title: 'Cần permission', body: x.name, sub: x.detail === 'permission' ? 'Claude đang chờ bạn cho phép một tool' : 'Claude đang hỏi bạn', project: x.project, cwd: x.cwd, sessionId: x.sessionId, canFocus: true });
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

function notify(title: string, body: string, urgent = false): void {
  if (!cfg.data.notifications) return;
  if (Notification.isSupported()) {
    const n = new Notification({ title, body, silent: !cfg.data.sound, urgency: urgent ? 'critical' : 'normal' });
    n.on('click', () => showPanel());
    n.show();
  } else if (process.platform === 'linux') {
    execFile('notify-send', ['-a', 'JakWatcher', ...(urgent ? ['-u', 'critical'] : []), title, body], () => {});
  }
  if (cfg.data.sound) shell.beep();
}

function onTurnEnded(e: TurnEndedEvent): void {
  const { session, turn } = e;
  if (turn.durationMs < 2000 && turn.toolCount === 0) return; // trivial reply, not worth a notification
  const dur = formatDuration(turn.durationMs);
  const base = { project: session.project, cwd: session.cwd, sessionId: session.sessionId, body: session.name, canFocus: true };
  if (turn.kind === 'done') {
    showSpeech({ ...base, kind: 'done', title: 'Xong rồi', sub: `${dur} · ${turn.toolCount} tools` });
    notify(`✓ ${session.project}: xong`, `${session.name} · ${dur} · ${turn.toolCount} tools`);
  } else if (turn.kind === 'needs_you') {
    showSpeech({ ...base, kind: 'needs_you', title: session.detail === 'permission' ? 'Cần permission' : 'Đang hỏi bạn', sub: `sau ${dur} · ${turn.toolCount} tools` });
    notify(`◆ ${session.project}: cần bạn`, `${session.name} · ${session.detail} · ${dur}`, true);
  } else {
    showSpeech({ ...base, kind: 'error', title: 'Lỗi API', sub: `sau ${dur}` });
    notify(`✖ ${session.project}: lỗi`, `${session.name} · ${dur}`, true);
  }
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    { label: 'Mở / đóng panel', click: () => togglePanel() },
    { label: 'Hiện bubble', click: () => { bubble?.show(); } },
    { label: 'Mở panel khi khởi động', type: 'checkbox', checked: cfg.data.startExpanded, click: (m) => { cfg.set('startExpanded', m.checked); } },
    { label: 'Ghim trên cùng', type: 'checkbox', checked: cfg.data.alwaysOnTop, click: (m) => { cfg.set('alwaysOnTop', m.checked); if (win) applyPin(win, m.checked); sendConfig(); } },
    { label: 'Hộp thoại cạnh bubble', type: 'checkbox', checked: cfg.data.speech, click: (m) => { cfg.set('speech', m.checked); sendConfig(); } },
    { label: 'Thông báo hệ thống', type: 'checkbox', checked: cfg.data.notifications, click: (m) => { cfg.set('notifications', m.checked); sendConfig(); } },
    { label: 'Âm thanh', type: 'checkbox', checked: cfg.data.sound, click: (m) => { cfg.set('sound', m.checked); sendConfig(); } },
    { type: 'separator' },
    { label: 'Copy hook snippet (settings.json)', click: () => { clipboard.writeText(JSON.stringify(hookSettingsSnippet(cfg.data.hookPort), null, 2)); notify('JakWatcher', 'Đã copy khối "hooks" vào clipboard. Dán vào ~/.claude/settings.json'); } },
    { label: 'Mở thư mục dữ liệu', click: () => shell.openPath(watcher.opts.dataDir) },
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
    case 'focus': {
      const sess = watcher.snapshot().find(x => x.sessionId === payload);
      if (!sess) return 'Session không còn';
      return await focusSession(sess);
    }
    case 'hover': hoverSpeech(!!payload); break;
    case 'startExpanded': cfg.set('startExpanded', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'speech': cfg.set('speech', !!payload); tray?.setContextMenu(buildTrayMenu()); break;
    case 'version': return app.getVersion();
    case 'fitHeight': {
      if (win && typeof payload === 'number') {
        const b = win.getBounds();
        const maxH = screen.getDisplayMatching(b).workArea.height - 40;
        const h = Math.max(120, Math.min(maxH, Math.round(payload)));
        if (Math.abs(h - b.height) > 4) win.setSize(b.width, h, false);
      }
      break;
    }
  }
  sendConfig();
  return cfg.data;
});

app.whenReady().then(async () => {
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
  bubble = createBubble();
  speech = createSpeech();

  if (process.argv.includes('--smoke')) {
    setTimeout(async () => {
      const shot = process.env.SMOKE_SHOT;
      if (shot && win) {
        showPanel();
        await new Promise(r => setTimeout(r, 800));
        const fs = require('node:fs');
        const snap = async (suffix: string) => { await new Promise(r => setTimeout(r, 500)); const i = await win!.webContents.capturePage(); fs.writeFileSync(shot.replace(/\.png$/, suffix + '.png'), i.toPNG()); };
        const img = await win.webContents.capturePage(); fs.writeFileSync(shot, img.toPNG());
        await win.webContents.executeJavaScript(`document.querySelector('.row')?.click()`); await snap('-detail');
        await win.webContents.executeJavaScript(`document.querySelector('.row')?.click(); document.querySelector('#compact').click()`); await snap('-compact');
        await win.webContents.executeJavaScript(`document.querySelector('#compact').click(); document.querySelector('nav button[data-tab=hist]').click()`); await snap('-hist');
        await win.webContents.executeJavaScript(`document.querySelector('nav button[data-tab=stats]').click()`); await snap('-stats');
        await win.webContents.executeJavaScript(`document.querySelector('nav button[data-tab=live]').click()`);
        await win.webContents.executeJavaScript(`document.querySelector('#gear').click()`); await snap('-settings');
        await win.webContents.executeJavaScript(`document.querySelector('#gear').click()`);
        if (bubble) { const bi = await bubble.webContents.capturePage(); require('node:fs').writeFileSync(shot.replace(/\.png$/, '-bubble.png'), bi.toPNG()); }
        showSpeech({ kind: 'done', title: 'Xong rồi', body: 'Endpoint BuySellVouchers qua Nexus', sub: '4m12s · 23 tools', project: 'pricing-engine' });
        showSpeech({ kind: 'needs_you', title: 'Cần permission', body: 'Landing page BYD VIG Đà Lạt', sub: 'Claude đang chờ bạn cho phép một tool', project: 'byd-vig-dalat', canFocus: true, sessionId: 'demo' });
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
