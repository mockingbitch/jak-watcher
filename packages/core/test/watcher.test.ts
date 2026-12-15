import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Watcher } from '../src/watcher';
import { encodeCwd } from '../src/paths';
import type { SessionSnapshot } from '../src/types';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-claude-'));
  const cwd = '/home/u/Desktop/proj.x';
  const sid = '11111111-2222-3333-4444-555555555555';
  const pdir = path.join(root, 'projects', encodeCwd(cwd));
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.mkdirSync(pdir, { recursive: true });
  const transcript = path.join(pdir, `${sid}.jsonl`);
  fs.writeFileSync(transcript, '');
  const reg = (status: string, statusUpdatedAt: number, pid = process.pid) => fs.writeFileSync(
    path.join(root, 'sessions', `${pid}.json`),
    JSON.stringify({ pid, sessionId: sid, cwd, name: 'My session', status, statusUpdatedAt, startedAt: 1000, entrypoint: 'cli', version: '2.1.347' }),
  );
  const append = (obj: unknown) => fs.appendFileSync(transcript, JSON.stringify(obj) + '\n');
  return { root, cwd, sid, reg, append, dataDir: path.join(root, 'data') };
}

const asst = (ts: number, content: unknown[]) => ({ type: 'assistant', timestamp: new Date(ts).toISOString(), isSidechain: false, message: { content } });

test('registry busy->idle produces a done turn and ETA after 3 turns', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  let t = 10_000;
  f.reg('idle', t); w.tick(t);
  let s = w.snapshot()[0];
  assert.equal(s.name, 'My session');
  assert.equal(s.project, 'proj.x');
  assert.equal(s.state, 'idle');

  for (let i = 0; i < 3; i++) {
    t += 1000; f.reg('busy', t); f.append(asst(t, [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }])); w.tick(t);
    s = w.snapshot()[0];
    assert.equal(s.state, 'busy');
    assert.equal(s.detail, 'tool: Bash');
    assert.equal(s.turnToolCount, 1);
    t += 30_000; f.reg('idle', t); f.append(asst(t, [{ type: 'text', text: 'Done.' }])); w.tick(t);
    assert.equal(w.snapshot()[0].state, 'busy', 'grace period while transcript still moving');
    w.tick(t + 3000);
    s = w.snapshot()[0];
    assert.equal(s.state, 'idle');
    assert.equal(s.lastTurn?.kind, 'done');
    assert.equal(s.lastTurn?.durationMs, 30_000);
  }
  assert.deepEqual(ended, ['done', 'done', 'done']);
  t += 1000; f.reg('busy', t); w.tick(t);
  s = w.snapshot()[0];
  assert.equal(s.eta?.n, 3);
  assert.equal(s.eta?.p50Ms, 30_000);
  w.stop();
});

test('question at end of turn => needs_you, not done; API error => error', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const needs: SessionSnapshot[] = [];
  w.on('needs-you', s => needs.push(s));
  let t = 9_000;
  f.reg('idle', t); w.tick(t); // first tick seeds the (empty) transcript
  t = 10_000;
  f.reg('busy', t); f.append(asst(t, [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }])); w.tick(t);
  t += 5000; f.reg('idle', t); w.tick(t); w.tick(t + 3000);
  assert.equal(w.snapshot()[0].state, 'needs_you');
  assert.equal(needs.length, 1);
  // new prompt clears it
  t += 5000; f.reg('busy', t); f.append({ type: 'user', timestamp: new Date(t).toISOString(), message: { content: 'ok go' } }); w.tick(t);
  assert.equal(w.snapshot()[0].state, 'busy');
  t += 5000; f.append({ ...asst(t, [{ type: 'text', text: 'API Error: 500' }]), isApiErrorMessage: true }); f.reg('idle', t); w.tick(t); w.tick(t + 3000);
  assert.equal(w.snapshot()[0].state, 'error');
  w.stop();
});

test('dead pid => ended, then removed after retention', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null, endedRetentionMs: 1000 });
  f.reg('busy', 10_000, 999999999); // pid that cannot exist
  w.tick(10_000);
  assert.equal(w.snapshot()[0].state, 'ended');
  w.tick(12_000);
  assert.equal(w.snapshot().length, 0);
  w.stop();
});

test('hook events drive state and permission detection', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  f.reg('busy', 10_000); w.tick(10_000);
  const hook = (ev: string, extra: Record<string, unknown> = {}) => (w as any).onHook({ session_id: f.sid, cwd: f.cwd, hook_event_name: ev, ...extra });
  hook('UserPromptSubmit');
  hook('PreToolUse', { tool_name: 'Edit' });
  assert.equal(w.snapshot()[0].detail, 'tool: Edit');
  hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  assert.equal(w.snapshot()[0].state, 'needs_you');
  hook('PostToolUse', { tool_name: 'Bash' });
  assert.equal(w.snapshot()[0].state, 'busy');
  hook('Stop');
  const s = w.snapshot()[0];
  assert.equal(s.state, 'idle');
  assert.equal(s.lastTurn?.kind, 'done');
  assert.equal(s.source, 'hook');
  w.stop();
});

test('existing transcript history is not replayed as a live turn on startup', () => {
  const f = fixture();
  const old = 1_000_000;
  f.append({ type: 'user', timestamp: new Date(old).toISOString(), message: { content: 'old prompt' } });
  f.append(asst(old + 1000, [{ type: 'tool_use', name: 'Bash', input: {} }]));
  f.append({ type: 'cost-state', totalCostUSD: 2.5 });
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: unknown[] = [];
  w.on('turn-ended', e => ended.push(e));
  f.reg('idle', 5_000_000); w.tick(5_000_000); w.tick(5_003_000);
  const s = w.snapshot()[0];
  assert.equal(s.state, 'idle');
  assert.equal(s.turnToolCount, 0);
  assert.equal(s.costUSD, 2.5);
  assert.equal(ended.length, 0);
  assert.equal(w.history.all().length, 0);
  w.stop();
});

test('stale registry timestamps do not produce multi-day turns', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const now = 100 * 3_600_000; // 100h
  // registry claims busy since t=0 while the session started at 99h: the turn must start at the session start
  fs.writeFileSync(path.join(f.root, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: f.sid, cwd: f.cwd, name: 'x', status: 'busy', statusUpdatedAt: 1000, startedAt: 99 * 3_600_000 }));
  w.tick(now);
  const s = w.snapshot()[0];
  assert.equal(s.turnStartedAt, 99 * 3_600_000);
  w.stop();
});
