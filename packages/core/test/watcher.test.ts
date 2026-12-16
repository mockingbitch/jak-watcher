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

// ---- background agents (subagents/*.meta.json next to the transcript) ----

function agentFiles(f: ReturnType<typeof fixture>) {
  const dir = path.join(f.root, 'projects', encodeCwd(f.cwd), f.sid, 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const meta = (id: string, extra: Record<string, unknown> = {}, mtime?: Date) => {
    const file = path.join(dir, `agent-${id}.meta.json`);
    fs.writeFileSync(file, JSON.stringify({ agentType: 'reviewer', description: 'Review', requestShape: 'background', ...extra }));
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), '{}\n');
    if (mtime) { fs.utimesSync(file, mtime, mtime); fs.utimesSync(path.join(dir, `agent-${id}.jsonl`), mtime, mtime); }
  };
  return { dir, meta };
}

test('main agent hands work to a background agent: no done until the agent finishes', () => {
  const f = fixture();
  const a = agentFiles(f);
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  let t = 10_000;
  f.reg('idle', t); w.tick(t);
  t += 1000; f.reg('busy', t); f.append(asst(t, [{ type: 'tool_use', name: 'Agent', input: {} }])); a.meta('a1'); w.tick(t);
  t += 5000; f.reg('idle', t); f.append(asst(t, [{ type: 'text', text: 'The reviewer is running; I will report back.' }])); w.tick(t);
  t += 3000; w.tick(t);
  let s = w.snapshot()[0];
  assert.equal(s.state, 'busy', 'still working through the agent');
  assert.equal(s.detail, 'chờ 1 agent');
  assert.equal(s.subagentsActive, 1);
  assert.deepEqual(ended, []);
  // agent ends -> main resumes with its result -> main ends: one done for the whole chain
  a.meta('a1', { finished: true });
  t += 3000; f.reg('busy', t); w.tick(t);
  t += 3000; f.reg('idle', t); w.tick(t); w.tick(t + 3000);
  s = w.snapshot()[0];
  assert.equal(s.state, 'idle');
  assert.deepEqual(ended, ['done']);
  assert.equal(s.lastTurn?.durationMs, t - 11_000, 'one turn from the prompt to the end of the chain');
  w.stop();
});

test('a stopped agent without "finished" ends through its task-notification', () => {
  const f = fixture();
  const a = agentFiles(f);
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  let t = 10_000;
  f.reg('idle', t); w.tick(t);
  t += 1000; f.reg('busy', t); a.meta('a2'); w.tick(t);
  t += 3000; f.reg('idle', t); w.tick(t); w.tick(t + 3000);
  assert.equal(w.snapshot()[0].state, 'busy');
  f.append({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() + 2000).toISOString(),
    content: '<task-notification>\n<task-id>a2</task-id>\n<status>stopped</status>\n</task-notification>' });
  t += 10_000; w.tick(t);
  assert.equal(w.snapshot()[0].state, 'idle');
  assert.deepEqual(ended, ['done']);
  w.stop();
});

test('agents left by an earlier process, or silent for 30 min, are ignored', () => {
  const f = fixture();
  const a = agentFiles(f);
  const startedAt = Date.now() - 60_000;
  fs.writeFileSync(path.join(f.root, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: f.sid, cwd: f.cwd, status: 'idle', statusUpdatedAt: 1000, startedAt }));
  a.meta('orphan', {}, new Date(startedAt - 3_600_000));   // previous process, never finished
  a.meta('silent', {}, new Date(Date.now() - 31 * 60_000)); // same process but quiet for 31 min (meta older than start too)
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  w.tick(Date.now());
  const s = w.snapshot()[0];
  assert.equal(s.state, 'idle');
  assert.equal(s.subagentsActive, 0);
  w.stop();
});

test('main agent asks the user while agents still run => needs_you now, agents do not restart the turn', () => {
  const f = fixture();
  const a = agentFiles(f);
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  let t = 10_000;
  f.reg('idle', t); w.tick(t);
  t += 1000; f.reg('busy', t); a.meta('a3'); w.tick(t);
  t += 3000; f.reg('idle', t); f.append(asst(t, [{ type: 'text', text: 'While it runs: should I also bump the version?' }])); w.tick(t); w.tick(t + 3000);
  t += 6000; w.tick(t);
  assert.deepEqual(ended, ['needs_you']);
  assert.equal(w.snapshot()[0].state, 'needs_you');
  assert.equal(w.snapshot()[0].subagentsActive, 1, 'agent still shown');
  w.stop();
});

test('a resumed session leaves a dead registry file with the same sessionId: the live one wins', () => {
  const f = fixture();
  const dead = 4_194_303; // above pid_max on Linux, never alive
  fs.writeFileSync(path.join(f.root, 'sessions', `${dead}.json`), JSON.stringify({ pid: dead, sessionId: f.sid, cwd: f.cwd, status: 'idle', statusUpdatedAt: 500, startedAt: 100 }));
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  let t = 10_000;
  f.reg('busy', t); w.tick(t);
  for (let i = 0; i < 5; i++) { t += 1000; w.tick(t); }
  const s = w.snapshot();
  assert.equal(s.length, 1);
  assert.equal(s[0].state, 'busy');
  assert.equal(s[0].pid, process.pid);
  assert.deepEqual(ended, []);
  w.stop();
});

test('hook events from inside a subagent do not move the main turn', () => {
  const f = fixture();
  const w = new Watcher({ claudeDir: f.root, dataDir: f.dataDir, hookPort: null });
  f.reg('idle', 1000); w.tick(Date.now());
  (w as any).onHook({ session_id: f.sid, hook_event_name: 'UserPromptSubmit' });
  (w as any).onHook({ session_id: f.sid, hook_event_name: 'Stop' });
  assert.equal(w.snapshot()[0].state, 'idle');
  (w as any).onHook({ session_id: f.sid, hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a9' });
  assert.equal(w.snapshot()[0].state, 'idle', 'a subagent tool call is not the main agent working');
  w.stop();
});
