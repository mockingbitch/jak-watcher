import { app, net, shell } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, pickAsset, parseSha256Sums } from '@jakwatcher/core';
import { noNewPrivileges, startCopy } from './relaunch';
import type { InstallKind, ReleaseAsset, ReleaseInfo } from '@jakwatcher/core';

/**
 * In-app updates from GitHub Releases, without electron-updater: builds are unsigned (Squirrel.Mac refuses them)
 * and we ship several package types. Each install kind gets the update path that works for it:
 * AppImage replaces itself, .deb goes through pkexec + apt, the Windows installer runs the new setup.exe,
 * macOS downloads the dmg/zip and shows it; everything else opens the release page.
 * Every download is checked against the release's SHA256SUMS.txt before it is used.
 */

const REPO = 'mockingbitch/jak-watcher';
const DEFAULT_API = `https://api.github.com/repos/${REPO}/releases/latest`;
// For testing against a local server. The download-URL check below is relaxed only in that case.
const API = process.env.JAKWATCHER_UPDATE_API || DEFAULT_API;
const TRUSTED_DOWNLOAD = `https://github.com/${REPO}/releases/download/`;

export type UpdateStatus = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'installing' | 'manual' | 'error';

export interface UpdateState {
  current: string;
  kind: InstallKind;
  kindLabel: string;
  status: UpdateStatus;
  latest?: string;
  pageUrl?: string;
  /** true when the button can download and install in place; false means it opens the release page */
  canInstall: boolean;
  progress?: number;      // 0..1 while downloading
  message?: string;       // what happened / what the user should do next
  checkedAt?: number;
}

export function detectInstallKind(): InstallKind {
  if (!app.isPackaged) return 'dev';
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'win32') {
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'win-portable';            // set by electron-builder's portable launcher
    if (fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall JakWatcher.exe'))) return 'win-setup';
    return 'win-zip';
  }
  if (process.platform === 'linux') {
    if (process.env.APPIMAGE) return 'appimage';
    if (process.execPath.startsWith('/opt/') && fs.existsSync('/var/lib/dpkg/info/jakwatcher.list')) return 'deb';
  }
  return 'other';
}

const KIND_LABEL: Record<InstallKind, string> = {
  appimage: 'AppImage', deb: 'gói .deb', 'win-setup': 'bản cài Windows', 'win-portable': 'bản portable',
  'win-zip': 'bản zip', mac: 'macOS', other: 'thư mục giải nén', dev: 'chạy từ mã nguồn',
};
export const kindLabel = (k: InstallKind) => KIND_LABEL[k];

export class Updater {
  state: UpdateState;
  private release?: ReleaseInfo;
  private asset?: ReleaseAsset;
  private busy = false;

  constructor(
    private readonly onChange: (s: UpdateState) => void,
    /** flush config/history and stop timers before the app exits for an update */
    private readonly beforeExit: () => void,
  ) {
    const kind = detectInstallKind();
    this.state = { current: app.getVersion(), kind, kindLabel: kindLabel(kind), status: 'idle', canInstall: false };
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  /** Ask GitHub for the latest release. Never throws; failures end up in state.message. */
  async check(): Promise<UpdateState> {
    if (this.busy) return this.state;
    this.set({ status: 'checking', message: undefined });
    try {
      const res = await fetchWithTimeout(API, 15_000, { Accept: 'application/vnd.github+json' });
      if (res.status === 404) { this.set({ status: 'none', checkedAt: Date.now(), message: 'Chưa có bản phát hành nào' }); return this.state; }
      if (res.status === 403 || res.status === 429) throw new Error('GitHub tạm giới hạn số lần kiểm tra, thử lại sau');
      if (!res.ok) throw new Error(`GitHub trả về ${res.status}`);
      const rel = await res.json() as ReleaseInfo;
      if (!rel?.tag_name || !Array.isArray(rel.assets)) throw new Error('Phản hồi không hợp lệ');
      this.release = rel;
      if (rel.draft || rel.prerelease || compareVersions(rel.tag_name, this.state.current) <= 0) {
        this.set({ status: 'none', latest: rel.tag_name.replace(/^v/, ''), pageUrl: rel.html_url, checkedAt: Date.now(), canInstall: false });
        return this.state;
      }
      this.asset = pickAsset(rel, this.state.kind, process.arch);
      const canInstall = !!this.asset && trustedUrl(this.asset.browser_download_url);
      this.set({ status: 'available', latest: rel.tag_name.replace(/^v/, ''), pageUrl: rel.html_url, checkedAt: Date.now(), canInstall });
    } catch (e: any) {
      this.set({ status: 'error', checkedAt: Date.now(), message: `Không kiểm tra được cập nhật: ${e?.message ?? e}` });
    }
    return this.state;
  }

  openPage(): void {
    void shell.openExternal(this.state.pageUrl || `https://github.com/${REPO}/releases/latest`);
  }

  /** The "Cập nhật" button: download + verify + hand over to the right installer, or open the page. */
  async install(): Promise<UpdateState> {
    if (this.busy || this.state.status !== 'available') return this.state;
    if (!this.state.canInstall || !this.asset || !this.release) {
      this.openPage();
      this.set({ status: 'manual', message: 'Đã mở trang tải về. Bản này không tự cập nhật được, hãy tải và cài thủ công.' });
      return this.state;
    }
    this.busy = true;
    try {
      const sumsAsset = this.release.assets.find(a => a.name === 'SHA256SUMS.txt');
      if (!sumsAsset || !trustedUrl(sumsAsset.browser_download_url)) throw new Error('bản phát hành thiếu SHA256SUMS.txt nên không xác minh được file');
      const sums = parseSha256Sums(await (await fetchWithTimeout(sumsAsset.browser_download_url, 30_000)).text());
      const expected = sums.get(this.asset.name);
      if (!expected) throw new Error(`SHA256SUMS.txt không có dòng cho ${this.asset.name}`);

      const dir = this.state.kind === 'mac' ? app.getPath('downloads') : privateTempDir();
      const file = path.join(dir, this.asset.name);
      this.set({ status: 'downloading', progress: 0, message: undefined });
      const actual = await download(this.asset.browser_download_url, file, this.asset.size, p => this.set({ progress: p }));
      if (actual !== expected) { fs.rmSync(file, { force: true }); throw new Error('file tải về không khớp checksum, đã xoá'); }

      this.set({ status: 'installing', progress: 1 });
      await this.handOver(file);
    } catch (e: any) {
      this.set({ status: 'available', progress: undefined, message: `Cập nhật thất bại: ${e?.message ?? e}` });
    } finally {
      this.busy = false;
    }
    return this.state;
  }

  private async handOver(file: string): Promise<void> {
    switch (this.state.kind) {
      case 'appimage': {
        const target = process.env.APPIMAGE!;
        const tmp = `${target}.update`;
        try {
          fs.copyFileSync(file, tmp);          // same directory as the target, so the rename below is atomic
          fs.chmodSync(tmp, 0o755);
          fs.renameSync(tmp, target);          // the running copy keeps its old inode
        } catch (e: any) {
          fs.rmSync(tmp, { force: true });
          shell.showItemInFolder(file);
          throw new Error(`không ghi được vào ${path.dirname(target)} (${e.code ?? e.message}); file mới đã được mở trong thư mục tải về`);
        }
        this.relaunch(target);
        return;
      }
      case 'deb': {
        const install = ['pkexec', 'env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', file];
        // Started by something that forbids gaining privileges: have the user's systemd run it instead.
        if (noNewPrivileges()) install.unshift('systemd-run', '--user', '--wait', '--collect', '--quiet');
        const code = await run(install[0], install.slice(1));
        if (code === 0) { this.relaunch(); return; }
        if (code === 126) throw new Error('đã huỷ nhập mật khẩu');
        if (code === 127) throw new Error(`không xin được quyền admin. Cài tay: sudo apt install ${file}`);
        if (code === -1) {                       // no pkexec: let the desktop's package installer take it
          await shell.openPath(file);
          this.set({ status: 'manual', message: 'Đã mở gói .deb bằng trình cài của hệ thống. Cài xong thì mở lại JakWatcher.' });
          return;
        }
        throw new Error(`apt-get kết thúc với mã ${code}`);
      }
      case 'win-setup': {
        // Quit first so the installer finds nothing running; it remembers the previous install folder.
        const child = spawn(file, [], { detached: true, stdio: 'ignore' });
        child.unref();
        this.set({ status: 'installing', message: 'Đang mở bộ cài, JakWatcher sẽ tự đóng.' });
        setTimeout(() => { this.beforeExit(); app.exit(0); }, 800);
        return;
      }
      case 'mac': {
        if (file.endsWith('.dmg')) await shell.openPath(file); else shell.showItemInFolder(file);
        this.set({ status: 'manual', message: 'Đã tải về thư mục Downloads. Kéo JakWatcher mới vào Applications (thay bản cũ), rồi mở lại app.' });
        return;
      }
      default:
        this.openPage();
    }
  }

  private relaunch(execPath?: string): void {
    this.beforeExit();
    // Same arguments and environment: on Wayland they already carry the XWayland switch, so no second restart.
    // The new copy starts before this one is gone: hand it the single-instance lock and have it wait for us.
    const args = process.argv.slice(1).filter(a => !a.startsWith('--jw-wait-pid='));
    if (process.platform === 'linux') { app.releaseSingleInstanceLock(); args.push(`--jw-wait-pid=${process.pid}`); }
    startCopy(execPath ?? process.execPath, args);
    app.exit(0);
  }
}

const TEMP_PREFIX = 'jakwatcher-update-';

/**
 * A fresh folder that only this user can write to. With a fixed name in the shared /tmp, another user of the machine
 * could create it first and swap the package between the checksum test and the install, which runs as root.
 * Readable by others on purpose: apt reads the .deb as its own unprivileged user.
 */
function privateTempDir(): string {
  const tmp = app.getPath('temp');
  for (const f of fs.readdirSync(tmp).filter(f => f.startsWith(TEMP_PREFIX))) {
    try { fs.rmSync(path.join(tmp, f), { recursive: true, force: true }); } catch { /* another user's, or still in use */ }
  }
  const dir = fs.mkdtempSync(path.join(tmp, TEMP_PREFIX));
  fs.chmodSync(dir, 0o755);
  return dir;
}

function trustedUrl(u: string): boolean {
  return u.startsWith(TRUSTED_DOWNLOAD) || (API !== DEFAULT_API && /^https?:\/\//.test(u));
}

async function fetchWithTimeout(url: string, ms: number, headers: Record<string, string> = {}): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await net.fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': `JakWatcher/${app.getVersion()}`, ...headers } });
  } finally { clearTimeout(t); }
}

/** Stream url to file, reporting progress; returns the sha256 (hex) of what was written. */
async function download(url: string, file: string, expectedSize: number, onProgress: (p: number) => void): Promise<string> {
  const ctrl = new AbortController();
  let idle = setTimeout(() => ctrl.abort(), 60_000);   // abort if no data for a minute, however long the download
  const res = await net.fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': `JakWatcher/${app.getVersion()}` } });
  if (!res.ok || !res.body) { clearTimeout(idle); throw new Error(`tải về lỗi ${res.status}`); }
  const total = Number(res.headers.get('content-length')) || expectedSize || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file, { mode: 0o644 });
  const reader = res.body.getReader();
  let got = 0, lastReport = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), 60_000);
      hash.update(value);
      if (!out.write(value)) await new Promise<void>(r => out.once('drain', () => r()));
      got += value.length;
      const now = Date.now();
      if (total && now - lastReport > 250) { lastReport = now; onProgress(Math.min(1, got / total)); }
    }
  } finally {
    clearTimeout(idle);
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  }
  return hash.digest('hex');
}

/** Exit code of a command; -1 if it could not be started (not installed). */
function run(cmd: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'ignore' });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code ?? 1));
  });
}
