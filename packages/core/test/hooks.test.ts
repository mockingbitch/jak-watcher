import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { HookServer, hookCommand, hookSettingsSnippet } from '../src/hooks';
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

test('hook server: takes curl, refuses anything sent by a web page, reports a taken port', async () => {
  const a = new HookServer(0);
  const got: unknown[] = [];
  a.on('hook', p => got.push(p));
  assert.equal(await a.start(), true);
  const port = ((a as any).server.address() as { port: number }).port;
  const post = (headers: Record<string, string>) => new Promise<number>((resolve) => {
    const r = http.request({ port, host: '127.0.0.1', path: '/hook', method: 'POST', headers }, res => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
    r.end(JSON.stringify({ session_id: 'x' }));
  });
  assert.equal(await post({ 'Content-Type': 'application/json' }), 200);
  assert.equal(await post({ 'Content-Type': 'text/plain', Origin: 'https://evil.example' }), 403);
  assert.equal(await post({ 'Content-Type': 'text/plain', Origin: 'null' }), 403);
  assert.equal(got.length, 1);
  const b = new HookServer(port);
  b.on('error', () => {});
  assert.equal(await b.start(), false);
  a.stop();
});
