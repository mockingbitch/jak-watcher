import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, pickAsset, parseSha256Sums, type ReleaseInfo } from '../src/update';

test('compareVersions orders numerically and ignores v prefix and prerelease suffix', () => {
  assert.ok(compareVersions('v0.2.0', '0.1.9') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0, 'numeric, not lexical');
  assert.ok(compareVersions('1.0.0', '1.0.1') < 0);
  assert.equal(compareVersions('v1.2.0', '1.2'), 0);
  assert.equal(compareVersions('1.2.0-beta.1', '1.2.0'), 0);
});

const asset = (name: string) => ({ name, size: 1, browser_download_url: `https://github.com/o/r/releases/download/v0.2.0/${name}` });
const release: ReleaseInfo = {
  tag_name: 'v0.2.0', html_url: 'https://github.com/o/r/releases/tag/v0.2.0',
  assets: [
    'JakWatcher-0.2.0-linux-amd64.deb', 'JakWatcher-0.2.0-linux-x86_64.AppImage', 'JakWatcher-0.2.0-win-x64-setup.exe',
    'JakWatcher-0.2.0-win-x64-portable.exe', 'JakWatcher-0.2.0-win-x64.zip', 'JakWatcher-0.2.0-mac-arm64.zip',
    'JakWatcher-0.2.0-mac-x64.zip', 'JakWatcher-0.2.0-mac-x64.dmg', 'SHA256SUMS.txt',
  ].map(asset),
};

test('pickAsset matches each install kind to its package', () => {
  assert.equal(pickAsset(release, 'appimage', 'x64')?.name, 'JakWatcher-0.2.0-linux-x86_64.AppImage');
  assert.equal(pickAsset(release, 'deb', 'x64')?.name, 'JakWatcher-0.2.0-linux-amd64.deb');
  assert.equal(pickAsset(release, 'win-setup', 'x64')?.name, 'JakWatcher-0.2.0-win-x64-setup.exe');
  assert.equal(pickAsset(release, 'mac', 'x64')?.name, 'JakWatcher-0.2.0-mac-x64.dmg', 'dmg preferred over zip');
  assert.equal(pickAsset(release, 'mac', 'arm64')?.name, 'JakWatcher-0.2.0-mac-arm64.zip', 'zip when no dmg');
});

test('pickAsset sends portable, zip, dev and unsupported arches to the release page', () => {
  for (const k of ['win-portable', 'win-zip', 'dev'] as const) assert.equal(pickAsset(release, k, 'x64'), undefined, k);
  assert.equal(pickAsset(release, 'appimage', 'arm64'), undefined, 'no arm64 Linux build is published');
  assert.equal(pickAsset({ ...release, assets: [] }, 'deb', 'x64'), undefined);
});

test('parseSha256Sums reads text and binary sha256sum lines', () => {
  const h = 'a'.repeat(64), H = 'B'.repeat(64);
  const m = parseSha256Sums(`${h}  JakWatcher-0.2.0-linux-amd64.deb\r\n${H} *JakWatcher-0.2.0-win-x64-setup.exe\n\njunk line\n`);
  assert.equal(m.get('JakWatcher-0.2.0-linux-amd64.deb'), h);
  assert.equal(m.get('JakWatcher-0.2.0-win-x64-setup.exe'), 'b'.repeat(64));
  assert.equal(m.size, 2);
});
