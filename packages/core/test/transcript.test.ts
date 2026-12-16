import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLine, TranscriptTailer, endsWithQuestion } from '../src/transcript';

const asst = (content: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({
  type: 'assistant', timestamp: '2026-12-15T07:00:00.000Z', cwd: '/tmp/p', gitBranch: 'main', isSidechain: false,
  message: { role: 'assistant', content, stop_reason: 'tool_use' }, ...extra,
});

test('parseLine: user prompt vs tool_result', () => {
  const prompt = parseLine(JSON.stringify({ type: 'user', timestamp: '2026-12-15T07:00:00Z', message: { role: 'user', content: 'hello' } }));
  assert.equal(prompt?.kind, 'user_prompt');
  const result = parseLine(JSON.stringify({ type: 'user', timestamp: '2026-12-15T07:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } }));
  assert.equal(result?.kind, 'tool_result');
  const attach = parseLine(JSON.stringify({ type: 'user', attachment: { type: 'hook_success' }, message: { content: [] } }));
  assert.equal(attach?.kind, 'other');
});

test('parseLine: assistant tool_use, question, api error, no text retained', () => {
  const e = parseLine(asst([{ type: 'thinking', thinking: 'secret' }, { type: 'tool_use', name: 'Bash', input: { command: 'rm -rf x' } }]));
  assert.equal(e?.kind, 'assistant');
  if (e?.kind !== 'assistant') return;
  assert.deepEqual(e.tools, ['Bash']);
  assert.equal(e.thinking, true);
  assert.equal(e.branch, 'main');
  assert.ok(!JSON.stringify(e).includes('secret'), 'thinking text must not leak');
  assert.ok(!JSON.stringify(e).includes('rm -rf'), 'tool input must not leak');

  const q = parseLine(asst([{ type: 'text', text: 'Bạn muốn dùng cách nào?' }]));
  assert.equal(q?.kind === 'assistant' && q.endsWithQuestion, true);
  const ask = parseLine(asst([{ type: 'tool_use', name: 'AskUserQuestion', id: 'q1', input: {} }]));
  assert.deepEqual(ask?.kind === 'assistant' && ask.questionIds, ['q1']);
  const esc = parseLine(JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }));
  assert.equal(esc?.kind, 'interrupted');
  const err = parseLine(asst([{ type: 'text', text: 'API Error: 529 overloaded' }], { isApiErrorMessage: true }));
  assert.equal(err?.kind === 'assistant' && err.apiError, true);
});

test('parseLine: cost-state and junk', () => {
  const c = parseLine(JSON.stringify({ type: 'cost-state', totalCostUSD: 1.5, totalLinesAdded: 10 }));
  assert.equal(c?.kind, 'cost');
  assert.equal(c?.kind === 'cost' && c.costUSD, 1.5);
  assert.equal(parseLine('not json'), null);
  assert.equal(parseLine(''), null);
});

test('TranscriptTailer: incremental reads with partial lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-'));
  const f = path.join(dir, 's.jsonl');
  fs.writeFileSync(f, asst([{ type: 'tool_use', name: 'Read', input: {} }]) + '\n');
  const t = new TranscriptTailer(f);
  assert.equal(t.poll().length, 1);
  assert.equal(t.poll().length, 0);
  const line = asst([{ type: 'tool_use', name: 'Edit', input: {} }]);
  fs.appendFileSync(f, line.slice(0, 20));
  assert.equal(t.poll().length, 0, 'partial line not emitted');
  fs.appendFileSync(f, line.slice(20) + '\n');
  const evs = t.poll();
  assert.equal(evs.length, 1);
  assert.equal(evs[0].kind === 'assistant' && evs[0].tools[0], 'Edit');
});

test('endsWithQuestion looks past closing markdown, not past another sentence', () => {
  for (const t of ['Tiếp tục nhé?', '**Shall I continue?**', 'Which one (`a` or `b`?)', '“Go on?”\n', '続けますか？']) assert.equal(endsWithQuestion(t), true, t);
  for (const t of ['Done.', 'Why? Because it was slow.', '', 'see /x?y=1']) assert.equal(endsWithQuestion(t), false, t);
});
