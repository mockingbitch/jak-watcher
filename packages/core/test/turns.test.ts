// How turns end, driven the way Claude Code drives the app: hooks + transcript + registry on one clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Watcher } from '../src/watcher';
import { encodeCwd } from '../src/paths';

const SID = 's-1', CWD = '/home/u/p';

function live(body: (f: ReturnType<typeof setup>) => void): void {
  const real = Date.now;
  const f = setup(real());
  try { body(f); } finally { f.w.stop(); Date.now = real; }
}

function setup(t0: number) {
  let now = t0;
  Date.now = () => now;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-turns-'));
  const pdir = path.join(root, 'projects', encodeCwd(CWD));
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.mkdirSync(pdir, { recursive: true });
  const transcript = path.join(pdir, `${SID}.jsonl`);
  fs.writeFileSync(transcript, '');
  const w = new Watcher({ claudeDir: root, dataDir: path.join(root, 'data'), hookPort: null });
  const ended: string[] = [];
  w.on('turn-ended', e => ended.push(e.turn.kind));
  const line = (o: Record<string, unknown>) => fs.appendFileSync(transcript, JSON.stringify({ timestamp: new Date(now).toISOString(), ...o }) + '\n');
  const f = {
    w, ended, line,
    reg: (status: string) => fs.writeFileSync(path.join(root, 'sessions', `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: SID, cwd: CWD, name: 'x', status, statusUpdatedAt: now, startedAt: t0 - 60_000 })),
    run: (s: number) => { for (let i = 0; i < s; i++) { now += 1000; w.tick(now); } },
    ms: (n: number) => { now += n; },
    hook: (ev: string, extra: Record<string, unknown> = {}) => (w as any).onHook({ session_id: SID, cwd: CWD, hook_event_name: ev, ...extra }),
    user: (text: string) => line({ type: 'user', message: { content: [{ type: 'text', text }] } }),
    say: (text: string, extra: Record<string, unknown> = {}) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...extra }),
    call: (name: string, id: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, id }] } }),
    result: (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }),
    agent: (id: string, extra: Record<string, unknown> = {}) => {
      const dir = path.join(pdir, SID, 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `agent-${id}.meta.json`);
      fs.writeFileSync(file, JSON.stringify({ requestShape: 'background', ...extra }));
      fs.utimesSync(file, now / 1000, now / 1000);
    },
    at: () => w.snapshot()[0],
    /** a prompt was sent and Claude is working on it */
    prompt: () => { f.reg('idle'); f.run(1); f.reg('busy'); f.hook('UserPromptSubmit'); f.user('go'); f.run(3); },
  };
  return f;
}

test('question dialog: waits for the user while open, and does not colour the end of the turn', () => live(f => {
  f.prompt();
  f.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'q1' });
  f.call('AskUserQuestion', 'q1');
  f.run(6);
  f.hook('Notification', { notification_type: 'permission_prompt' });   // VS Code reports the dialog as one
  f.run(60);
  assert.equal(f.at().state, 'needs_you');
  assert.equal(f.at().detail, 'question');
  assert.equal(f.at().canDismiss, false, 'Claude really waits: nothing to dismiss');
  assert.deepEqual(f.ended, []);
  f.hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'q1' });
  f.result('q1');
  assert.equal(f.at().state, 'busy');
  f.run(5);
  f.say('All done.'); f.reg('idle'); f.hook('Stop', { last_assistant_message: 'All done.' });
  f.run(3);
  assert.deepEqual(f.ended, ['done']);
}));

test('question answered before the transcript is read does not reopen it', () => live(f => {
  f.prompt();
  f.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'q1' });
  f.call('AskUserQuestion', 'q1');
  f.ms(300);
  f.hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'q1' });
  f.run(1);                                  // reads the call; its result is not written yet
  assert.equal(f.at().state, 'busy');
}));

test('question dialog without hooks', () => live(f => {
  f.reg('idle'); f.run(1); f.reg('busy'); f.user('go'); f.run(2);
  f.call('AskUserQuestion', 'q1'); f.run(5);
  assert.equal(f.at().state, 'needs_you');
  f.result('q1'); f.run(2);
  assert.equal(f.at().state, 'busy');
  f.say('Done.'); f.reg('idle'); f.run(4);
  assert.deepEqual(f.ended, ['done']);
}));

test('Stop carries the question before the transcript has it', () => live(f => {
  f.prompt();
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Two options.\n\n**Shall I continue?**' });
  f.say('Two options.\n\n**Shall I continue?**');
  f.run(3);
  assert.deepEqual(f.ended, ['needs_you']);
  assert.equal(f.at().state, 'needs_you');
}));

test('Stop without the text (older Claude Code) reads the transcript first', () => live(f => {
  f.prompt();
  f.say('Shall I continue?'); f.reg('idle'); f.hook('Stop');
  assert.deepEqual(f.ended, ['needs_you']);
}));

test('a question from an earlier turn does not colour the next one', () => live(f => {
  f.prompt();
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Continue?' }); f.say('Continue?'); f.run(5);
  f.reg('busy'); f.hook('PreToolUse', { tool_name: 'Bash' }); f.run(3);      // woken up by a background task
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'The build passed.' }); f.run(3);
  assert.deepEqual(f.ended, ['needs_you', 'done']);
  assert.equal(f.at().state, 'idle');
}));

test('dismiss: needs_you goes back to idle, until the next turn asks again', () => live(f => {
  f.prompt();
  assert.equal(f.w.dismiss(SID), false, 'nothing to dismiss while working');
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Continue?' });
  f.run(3600);
  assert.equal(f.at().state, 'needs_you');
  assert.equal(f.at().canDismiss, true);
  assert.equal(f.w.dismiss(SID), true);
  assert.equal(f.at().state, 'idle');
  f.run(5);
  assert.equal(f.at().state, 'idle', 'stays dismissed');
  f.reg('busy'); f.hook('UserPromptSubmit'); f.run(3);
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'And now?' }); f.run(1);
  assert.equal(f.at().state, 'needs_you');
}));

test('Esc: ends at once and silently, with the Interrupt hook', () => live(f => {
  f.prompt();
  f.hook('PreToolUse', { tool_name: 'Bash' }); f.run(5);
  f.hook('Interrupt', { source: 'user', reason: 'stop' });
  f.user('[Request interrupted by user for tool use]');
  f.hook('PostToolUse', { tool_name: 'Bash' });          // async hook arriving late
  f.run(5);
  assert.deepEqual(f.ended, ['interrupted']);
  assert.equal(f.at().state, 'idle');
}));

test('Esc without an Interrupt hook: the transcript marker ends the turn', () => live(f => {
  f.prompt();
  f.hook('PreToolUse', { tool_name: 'Bash' }); f.run(5);
  f.user('[Request interrupted by user]'); f.reg('idle'); f.run(2);
  assert.deepEqual(f.ended, ['interrupted']);
  assert.equal(f.at().state, 'idle');
}));

test('Esc then a new prompt at once: the old marker does not stop the new turn', () => live(f => {
  f.prompt();
  f.user('[Request interrupted by user]');
  f.ms(200);
  f.hook('UserPromptSubmit'); f.user('do this instead');
  f.run(5);
  assert.equal(f.at().state, 'busy');
}));

test('API error: recovered => done; final => error, with or without StopFailure', () => live(f => {
  f.prompt();
  f.say('API Error: 529', { isApiErrorMessage: true }); f.run(5);
  f.hook('PreToolUse', { tool_name: 'Bash' }); f.say('Finished.'); f.run(3);
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Finished.' }); f.run(1);
  f.reg('busy'); f.hook('UserPromptSubmit'); f.run(2);
  f.reg('idle'); f.hook('StopFailure', { error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }); f.run(1);
  assert.equal(f.at().state, 'error');
  assert.equal(f.w.dismiss(SID), true);
  // a snippet from before v0.3.0 has no StopFailure: the registry tells
  f.reg('busy'); f.hook('UserPromptSubmit'); f.user('again'); f.run(5);
  f.say('API Error: 500', { isApiErrorMessage: true }); f.reg('idle'); f.run(5);
  assert.deepEqual(f.ended, ['done', 'error', 'error']);
}));

test('compacting the context in the middle of a turn does not end it', () => live(f => {
  f.prompt();
  f.hook('SessionStart', { source: 'compact' }); f.run(3);
  assert.equal(f.at().state, 'busy');
  assert.deepEqual(f.ended, []);
}));

test('background shell: the turn ends, marked as having work left until its notification', () => live(f => {
  f.prompt();
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'The build is running.', background_tasks: [{ id: 'b1', type: 'shell', status: 'running' }] });
  f.run(2);
  assert.deepEqual(f.ended, ['done'], 'a dev server never ends, so it cannot hold the turn');
  assert.equal(f.at().backgroundTasks, 1);
  f.line({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>b1</task-id>' });
  f.run(1);
  assert.equal(f.at().backgroundTasks, 0);
}));

test('background agents: started just before Stop holds the turn; one Stop does not list is over', () => live(f => {
  f.prompt();
  f.agent('a1');
  const tasks = [{ id: 'a1', type: 'subagent', status: 'running' }];
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Reviewer started.', background_tasks: tasks });
  assert.equal(f.at().state, 'busy');
  assert.equal(f.at().backgroundTasks, 0, 'agents are counted as agents');
  f.run(10);
  assert.deepEqual(f.ended, []);
  f.reg('busy'); f.hook('UserPromptSubmit'); f.run(2);
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'All done.', background_tasks: [] });   // killed without a trace
  f.run(4);
  assert.deepEqual(f.ended, ['done']);
}));

test('permission asked inside a background agent is cleared when that agent goes on', () => live(f => {
  f.prompt();
  f.agent('a1');
  f.reg('idle'); f.hook('Stop', { last_assistant_message: 'Started.', background_tasks: [{ id: 'a1', type: 'subagent' }] });
  f.hook('Notification', { notification_type: 'permission_prompt', agent_id: 'a1' }); f.run(2);
  assert.equal(f.at().state, 'needs_you');
  assert.equal(f.at().detail, 'permission');
  f.hook('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' }); f.run(2);
  assert.equal(f.at().state, 'busy');
  assert.deepEqual(f.ended, []);
}));

test('process ends in the middle of a turn: nothing is announced, also after a resume', () => live(f => {
  f.prompt();
  f.hook('SessionEnd'); f.run(2);
  assert.equal(f.at().state, 'ended');
  assert.deepEqual(f.ended, []);
  assert.equal(f.w.history.all().length, 0);
}));
