// "Launch at login" for all three platforms, plus the Windows-only "run as administrator" option.
//
// Linux:   an XDG autostart entry (~/.config/autostart/jakwatcher.desktop); Electron's login-item API is a no-op there.
// macOS:   app.setLoginItemSettings (SMAppService on macOS 13+; may need approval in System Settings › Login Items).
// Windows: the HKCU Run key via app.setLoginItemSettings, or, when "run as admin" is on, a logon task with
//          highest privileges, because the Run key cannot start an elevated program without a UAC prompt.
import { app } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AUTOSTART_MARKER, ELEVATED_FLAG, encodePowerShell, linuxAutostartEntry,
  windowsElevateScript, windowsTaskRegisterScript, windowsTaskUnregisterScript,
} from '@jakwatcher/core';

export interface Launch { exe: string; args: string[] }

/** How to start this same build again: the file the user actually has, not a temp extraction of it. */
export function launchCommand(): Launch {
  // AppImage: our binary lives in a FUSE mount that disappears; start the .AppImage file itself.
  if (process.env.APPIMAGE) return { exe: process.env.APPIMAGE, args: [] };
  // Windows portable: we run from a temp extraction that is deleted when the wrapper exits.
  if (process.env.PORTABLE_EXECUTABLE_FILE) return { exe: process.env.PORTABLE_EXECUTABLE_FILE, args: [] };
  // Dev: electron binary + the app folder.
  if (!app.isPackaged) return { exe: process.execPath, args: [app.getAppPath()] };
  return { exe: process.execPath, args: [] };
}

// ---------------------------------------------------------------- Linux

function linuxAutostartFile(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'autostart', 'jakwatcher.desktop');
}

function linuxIsEnabled(): boolean {
  try {
    const txt = fs.readFileSync(linuxAutostartFile(), 'utf8');
    // A user can disable an entry in GNOME Tweaks / KDE without deleting it.
    return txt.includes(AUTOSTART_MARKER) && !/^Hidden\s*=\s*true/m.test(txt) && !/^X-GNOME-Autostart-enabled\s*=\s*false/m.test(txt);
  } catch { return false; }
}

function linuxSet(on: boolean): void {
  const file = linuxAutostartFile();
  if (on) {
    const { exe, args } = launchCommand();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, linuxAutostartEntry(exe, args));
  } else {
    // Only remove a file we wrote.
    try { if (fs.readFileSync(file, 'utf8').includes(AUTOSTART_MARKER)) fs.unlinkSync(file); } catch { /* not there */ }
  }
}

// ---------------------------------------------------------------- Windows

let elevatedCache: boolean | undefined;
/** True when this process has an administrator token. `net session` needs one and is present on every Windows. */
export function isElevated(): boolean {
  if (process.platform !== 'win32') return false;
  if (elevatedCache === undefined) {
    elevatedCache = spawnSync('net', ['session'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }).status === 0;
  }
  return elevatedCache;
}

function powershell(script: string): Promise<number> {
  return new Promise(resolve => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(script)],
      { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => resolve(-1));
    p.on('exit', code => resolve(code ?? -1));
  });
}

/**
 * Run a script with administrator rights: directly when we already have them, otherwise through a UAC prompt.
 * Returns 0 on success, 1 when the prompt was refused, 2 when the script itself failed.
 */
async function powershellAsAdmin(script: string): Promise<number> {
  const body = `try {\n${script}\nexit 0\n} catch { exit 2 }`;
  if (isElevated()) return powershell(body);
  return powershell(windowsElevateScript('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePowerShell(body)], true));
}

function runKeyOptions(on: boolean): Electron.Settings {
  const { exe, args } = launchCommand();
  return { openAtLogin: on, path: exe, args };
}

// ---------------------------------------------------------------- public API

export interface AutostartResult { ok: boolean; message?: string }

/**
 * Whether the OS will start us at login. Asked from the OS, not the config, so removing the entry in
 * GNOME Tweaks / Task Manager / System Settings is respected. The admin logon task is the exception: reading
 * it may need admin rights, so for it the caller's config is trusted.
 */
export function isLaunchAtLoginEnabled(): boolean {
  if (process.platform === 'linux') return linuxIsEnabled();
  if (process.platform === 'win32') {
    const s = app.getLoginItemSettings(runKeyOptions(true));
    // executableWillLaunchAtLogin also accounts for "Disabled" in Task Manager › Startup apps.
    return s.executableWillLaunchAtLogin ?? s.openAtLogin;
  }
  return app.getLoginItemSettings().openAtLogin;
}

/** macOS 13+ may register the login item but wait for the user to allow it. */
export function macNeedsApproval(): boolean {
  return process.platform === 'darwin' && (app.getLoginItemSettings() as { status?: string }).status === 'requires-approval';
}

/**
 * Turn launch-at-login on or off. On Windows, admin selects the logon task (highest privileges) instead of the
 * Run key; the other mechanism is cleared so exactly one is active. hadTask: an admin logon task was registered
 * before this call (Windows), so it must be removed even if that needs a UAC prompt.
 */
export async function setLaunchAtLogin(on: boolean, admin: boolean, hadTask = false): Promise<AutostartResult> {
  try {
    if (process.platform === 'linux') { linuxSet(on); return { ok: true }; }
    if (process.platform === 'darwin') {
      app.setLoginItemSettings({ openAtLogin: on });
      return { ok: true, message: on && macNeedsApproval() ? 'Cần cho phép trong Cài đặt hệ thống › Mục đăng nhập' : undefined };
    }
    if (process.platform === 'win32') {
      if (on && admin) {
        const { exe, args } = launchCommand();
        const code = await powershellAsAdmin(windowsTaskRegisterScript(exe, args));
        if (code !== 0) return { ok: false, message: code === 1 ? 'Đã huỷ cấp quyền admin' : 'Không tạo được tác vụ khởi động' };
        app.setLoginItemSettings(runKeyOptions(false));
        return { ok: true };
      }
      // Remove the admin task if one may exist. Without admin rights that costs a UAC prompt, so only when we
      // know there was one (hadTask); an elevated process removes it for free either way.
      if (hadTask || isElevated()) {
        const code = await powershellAsAdmin(windowsTaskUnregisterScript());
        if (code === 1) return { ok: false, message: 'Đã huỷ cấp quyền admin, tác vụ khởi động vẫn còn' };
      }
      app.setLoginItemSettings(runKeyOptions(on));
      return { ok: true };
    }
    return { ok: false, message: 'Hệ điều hành không hỗ trợ' };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * Windows: start an elevated copy of ourselves (UAC prompt). Resolves true once it was started; the caller then
 * quits. The child gets ELEVATED_FLAG (so it never elevates again) and our pid (so it waits for us to exit
 * before it binds the hook port).
 */
export async function relaunchElevated(extraArgs: string[] = []): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const { exe, args } = launchCommand();
  const userArgs = process.argv.slice(app.isPackaged ? 1 : 2).filter(a => a !== ELEVATED_FLAG && !a.startsWith('--jw-wait-pid='));
  const code = await powershell(windowsElevateScript(exe, [...args, ...userArgs, ...extraArgs, ELEVATED_FLAG, `--jw-wait-pid=${process.pid}`]));
  return code === 0;
}

/** In an elevated child: wait (bounded) for the parent that started us to exit, so its port and lock are free. */
export async function waitForParentExit(timeoutMs = 8000): Promise<void> {
  const arg = process.argv.find(a => a.startsWith('--jw-wait-pid='));
  const pid = arg ? Number(arg.split('=')[1]) : 0;
  if (!pid) return;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise(r => setTimeout(r, 100));
  }
}
