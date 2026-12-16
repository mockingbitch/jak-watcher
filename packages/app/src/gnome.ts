// GNOME on Wayland: an app may not raise another app's window (GNOME shows "<app> is ready" instead), but the
// shell may. We ship a tiny shell extension (gnome-extension/) exposing one D-Bus method that does it, and use it
// first when "Tới cửa sổ" is clicked. Installing it takes effect at the next login (Wayland cannot reload the shell).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const EXT_UUID = 'jakwatcher@tabtab.me';
const BUNDLED = path.join(__dirname, '..', 'gnome-extension');
const OBJ = '/me/tabtab/JakWatcher';
const IFACE = 'me.tabtab.JakWatcher';

/** active: loaded and answering; installed: files in place, waiting for the next login; missing: not installed. */
export type ShellExtStatus = 'active' | 'installed' | 'missing';

export function isGnome(): boolean {
  return process.platform === 'linux' && /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
}

function userExtDir(): string {
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(data, 'gnome-shell', 'extensions', EXT_UUID);
}

function run(cmd: string, args: string[], timeout = 1500, env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; out: string }> {
  return new Promise(resolve => execFile(cmd, args, { timeout, env }, (err, out) => resolve({ ok: !err, out: String(out ?? '') })));
}

/**
 * gsettings reads dconf from $XDG_CONFIG_HOME/dconf/user but writes through the dconf service, which uses the real
 * one. With XDG_CONFIG_HOME pointed at an empty folder (a test run) a read-modify-write of a list would read []
 * and wipe the user's list. Drop the variable when it holds no dconf database.
 */
function gsettings(args: string[]): Promise<{ ok: boolean; out: string }> {
  const env = { ...process.env };
  if (env.XDG_CONFIG_HOME && !fs.existsSync(path.join(env.XDG_CONFIG_HOME, 'dconf', 'user'))) delete env.XDG_CONFIG_HOME;
  return run('gsettings', args, 3000, env);
}

/** The session process and its ancestors: the terminal, or the editor's extension host and main process. */
export function ancestorPids(pid: number): number[] {
  const out: number[] = [];
  for (let p = pid, i = 0; p > 1 && i < 32; i++) {
    out.push(p);
    try {
      // /proc/<pid>/stat: "pid (comm) state ppid ..."; comm may contain spaces and parentheses.
      const stat = fs.readFileSync(`/proc/${p}/stat`, 'utf8');
      p = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    } catch { break; }
  }
  return out;
}

function gvString(s: string): string {
  return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/** The folder's name, then its parents' up to (not including) the home folder: what an editor title may show. */
function folderNames(cwd: string): string[] {
  const home = os.homedir();
  const out: string[] = [];
  for (let d = cwd; out.length < 4 && d !== home && path.dirname(d) !== d; d = path.dirname(d)) out.push(path.basename(d));
  return out;
}

/** Ask the shell extension to raise the session's window. */
export async function shellFocus(pid: number, cwd: string): Promise<'ok' | 'none' | 'unavailable'> {
  if (!isGnome()) return 'unavailable';
  const pids = pid > 0 ? ancestorPids(pid) : [];
  const names = folderNames(cwd);
  const r = await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', OBJ,
    '--method', `${IFACE}.Focus`, pids.length ? `[${pids.join(', ')}]` : '@ai []',
    names.length ? `[${names.map(gvString).join(', ')}]` : '@as []']);
  if (!r.ok) return 'unavailable';
  return r.out.includes("'ok'") ? 'ok' : 'none';
}

function bundledVersion(): number {
  try { return Number(JSON.parse(fs.readFileSync(path.join(BUNDLED, 'metadata.json'), 'utf8')).version) || 0; } catch { return 0; }
}

function installedVersion(): number {
  try { return Number(JSON.parse(fs.readFileSync(path.join(userExtDir(), 'metadata.json'), 'utf8')).version) || 0; } catch { return 0; }
}

export async function shellExtStatus(): Promise<ShellExtStatus | undefined> {
  if (!isGnome()) return undefined;
  const r = await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', OBJ, '--method', `${IFACE}.Version`]);
  if (r.ok) return 'active';
  return installedVersion() ? 'installed' : 'missing';
}

function copyBundled(): void {
  const dir = userExtDir();
  fs.mkdirSync(dir, { recursive: true });
  // Read + write rather than copyFile: in a packaged app the source lives inside app.asar.
  for (const f of ['metadata.json', 'extension.js']) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(BUNDLED, f)));
}

/** Copy the extension into the user's extensions folder and mark it enabled; loads at the next login. */
export async function installShellExt(): Promise<{ ok: boolean; message: string }> {
  try { copyBundled(); } catch (e) { return { ok: false, message: (e as Error).message }; }
  // gnome-extensions enable refuses an extension the running shell has not scanned yet, so edit the list directly.
  const cur = await gsettings(['get', 'org.gnome.shell', 'enabled-extensions']);
  if (!cur.ok) return { ok: false, message: 'Không đọc được danh sách extension (gsettings)' };
  if (!cur.out.includes(`'${EXT_UUID}'`)) {
    const list = [...cur.out.matchAll(/'([^']+)'/g)].map(m => m[1]);
    list.push(EXT_UUID);
    const set = await gsettings(['set', 'org.gnome.shell', 'enabled-extensions', `[${list.map(gvString).join(', ')}]`]);
    if (!set.ok) return { ok: false, message: 'Không bật được extension (gsettings)' };
  }
  const blocked = await gsettings(['get', 'org.gnome.shell', 'disable-user-extensions']);
  if (blocked.out.trim() === 'true') return { ok: true, message: 'Đã cài, nhưng GNOME đang tắt mọi extension: bật lại trong ứng dụng Extensions' };
  return { ok: true, message: 'Đã cài. Đăng xuất rồi đăng nhập lại một lần để dùng' };
}

/** After an app update, refresh an installed extension whose bundled copy is newer (takes effect at next login). */
export function refreshShellExtIfOutdated(): void {
  if (!isGnome()) return;
  const have = installedVersion();
  if (have && have < bundledVersion()) { try { copyBundled(); } catch { /* keep the old one */ } }
}
