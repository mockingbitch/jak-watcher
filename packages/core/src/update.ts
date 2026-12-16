/**
 * Update logic that needs no Electron or network: version comparison, picking the release asset that matches how
 * the app was installed, and reading SHA256SUMS.txt. Asset names follow electron-builder's artifactName in
 * packages/app/package.json: JakWatcher-<version>-<os>-<arch>.<ext>.
 */

/** How this copy of the app was installed; decides what "update" can do. */
export type InstallKind =
  | 'appimage'      // Linux AppImage: replace the file in place and relaunch
  | 'deb'           // Linux .deb under /opt: install the new .deb through the system (pkexec apt)
  | 'win-setup'     // Windows NSIS install: run the new setup.exe
  | 'win-portable'  // Windows portable .exe: no in-place update, open the release page
  | 'win-zip'       // Windows unzipped folder: same
  | 'mac'           // macOS .app: download the new dmg/zip and show it
  | 'other'         // Linux unpacked folder or anything unrecognized: open the release page
  | 'dev';          // running from source

export interface ReleaseAsset { name: string; size: number; browser_download_url: string }
export interface ReleaseInfo { tag_name: string; html_url: string; draft?: boolean; prerelease?: boolean; assets: ReleaseAsset[] }

/** "v1.2.3" / "1.2.3-beta.1" -> [1,2,3]; prerelease suffixes are ignored. Non-numeric parts count as 0. */
export function parseVersion(v: string): number[] {
  const core = v.trim().replace(/^v/i, '').split(/[-+]/)[0];
  return core.split('.').map(p => { const n = parseInt(p, 10); return Number.isFinite(n) ? n : 0; });
}

/** >0 if a is newer than b, <0 if older, 0 if the same. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Suffixes to look for, in order of preference, for an install kind and CPU arch (process.arch). */
export function assetSuffixes(kind: InstallKind, arch: string): string[] {
  switch (kind) {
    case 'appimage': return ['-linux-x86_64.AppImage'];
    case 'deb': return ['-linux-amd64.deb'];
    case 'win-setup': return ['-win-x64-setup.exe'];
    case 'mac': { const a = arch === 'arm64' ? 'arm64' : 'x64'; return [`-mac-${a}.dmg`, `-mac-${a}.zip`]; }
    default: return [];
  }
}

/** The asset this install should download, or undefined when the update has to go through the release page. */
export function pickAsset(release: ReleaseInfo, kind: InstallKind, arch: string): ReleaseAsset | undefined {
  // The x64 Linux/Windows builds are the only ones published; an arm64 Linux/Windows machine gets the page instead.
  if ((kind === 'appimage' || kind === 'deb' || kind === 'win-setup') && arch !== 'x64') return undefined;
  for (const suffix of assetSuffixes(kind, arch)) {
    const a = release.assets.find(x => x.name.startsWith('JakWatcher-') && x.name.endsWith(suffix));
    if (a) return a;
  }
  return undefined;
}

/** Parse `sha256sum` output: "<64 hex>  <file>" (text mode) or "<64 hex> *<file>" (binary mode). */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}
