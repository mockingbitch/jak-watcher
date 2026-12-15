import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hookCommand, hookSettingsSnippet } from '../src/hooks';
import { encodeCwd } from '../src/paths';

test('hook command: POSIX shells discard output with /dev/null and always exit 0', () => {
  const c = hookCommand(4000, 'linux');
  assert.match(c, /^curl -s -m 2 /);
  assert.match(c, /http:\/\/127\.0\.0\.1:4000\/hook >\/dev\/null 2>&1; exit 0$/);
  assert.equal(hookCommand(4000, 'darwin'), c);
});

test('hook command: Windows form parses in Git Bash and PowerShell', () => {
  const c = hookCommand(4000, 'win32');
  assert.match(c, /^curl\.exe /, 'bare curl is Invoke-WebRequest in PowerShell 5');
  assert.match(c, /-o NUL /);
  assert.ok(!c.includes("'"), 'single quotes differ between shells');
  assert.ok(!c.includes('/dev/null') && !c.includes('2>&1') && !c.includes('||'));
  assert.match(c, /--data-binary "@-"/, '@- must be quoted: bare @name is splatting in PowerShell');
  assert.match(c, /; exit 0$/);
});

test('hook snippet uses the platform command for every event', () => {
  const s = hookSettingsSnippet(4000, 'win32') as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  const cmds = Object.values(s.hooks).map(e => e[0].hooks[0].command);
  assert.ok(cmds.length >= 8);
  for (const c of cmds) assert.equal(c, hookCommand(4000, 'win32'));
});

test('encodeCwd maps a Windows path the way Claude Code names project dirs', () => {
  assert.equal(encodeCwd('C:\\Users\\me\\my proj'), 'C--Users-me-my-proj');
  assert.equal(encodeCwd('/home/me/proj'), '-home-me-proj');
});
