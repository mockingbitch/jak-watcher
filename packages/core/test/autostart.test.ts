import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  desktopExecArg, linuxAutostartEntry, AUTOSTART_MARKER, psQuote, winArg, encodePowerShell,
  windowsTaskRegisterScript, windowsElevateScript,
} from '../src/autostart';

test('desktopExecArg leaves plain paths alone and quotes reserved characters', () => {
  assert.equal(desktopExecArg('/opt/JakWatcher/jakwatcher'), '/opt/JakWatcher/jakwatcher');
  assert.equal(desktopExecArg('/home/a b/JakWatcher.AppImage'), '"/home/a b/JakWatcher.AppImage"');
  // " $ ` \ are escaped inside the quotes, then backslashes are doubled again at the value level
  assert.equal(desktopExecArg('/x/$HOME'), '"/x/\\\\$HOME"');
  assert.equal(desktopExecArg('100%'), '100%%');
  assert.equal(desktopExecArg(''), '""');
});

test('linuxAutostartEntry is a valid desktop entry carrying our marker', () => {
  const e = linuxAutostartEntry('/home/u/Apps/JakWatcher.AppImage');
  assert.match(e, /^\[Desktop Entry\]\n/);
  assert.match(e, /\nExec=\/home\/u\/Apps\/JakWatcher\.AppImage\n/);
  assert.match(e, /\nX-GNOME-Autostart-enabled=true\n/);
  assert.ok(e.includes(AUTOSTART_MARKER));
  assert.match(linuxAutostartEntry('/usr/bin/electron', ['/src/my app']), /\nExec=\/usr\/bin\/electron "\/src\/my app"\n/);
});

test('psQuote doubles single quotes', () => {
  assert.equal(psQuote("C:\\Users\\O'Brien\\x.exe"), "'C:\\Users\\O''Brien\\x.exe'");
});

test('winArg follows CommandLineToArgvW quoting', () => {
  assert.equal(winArg('--jw-elevated'), '--jw-elevated');
  assert.equal(winArg('C:\\Program Files\\x'), '"C:\\Program Files\\x"');
  assert.equal(winArg('C:\\a b\\'), '"C:\\a b\\\\"', 'trailing backslash doubled before the closing quote');
  assert.equal(winArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(winArg(''), '""');
});

test('encodePowerShell is base64 UTF-16LE', () => {
  assert.equal(Buffer.from(encodePowerShell('exit 0'), 'base64').toString('utf16le'), 'exit 0');
});

test('task script: highest privileges, current user, no 72h limit, quoted exe', () => {
  const s = windowsTaskRegisterScript("C:\\Users\\O'B\\AppData\\Local\\Programs\\JakWatcher\\JakWatcher.exe");
  assert.match(s, /-Execute 'C:\\Users\\O''B\\AppData/);
  assert.match(s, /-RunLevel Highest/);
  assert.match(s, /-LogonType Interactive/);
  assert.match(s, /-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
  assert.match(s, /-AllowStartIfOnBatteries/);
  assert.doesNotMatch(s, /-Argument /, 'no empty -Argument');
  assert.match(windowsTaskRegisterScript('C:\\x.exe', ['--a', 'b c']), /-Argument '--a "b c"'/);
});

test('elevate script reports refusal as exit 1 and passes args as one command line', () => {
  const s = windowsElevateScript('C:\\x.exe', ['--jw-elevated', 'C:\\my app']);
  assert.match(s, /-ArgumentList '--jw-elevated "C:\\my app"'/);
  assert.match(s, /-Verb RunAs/);
  assert.match(s, /catch \{ exit 1 \}/);
  assert.match(windowsElevateScript('powershell.exe', ['-NoProfile'], true), /-Wait -PassThru/);
});
