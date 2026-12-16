import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore, dropOverlaps } from '../src/history';
import type { TurnRecord } from '../src/types';

const turn = (startS: number, endS: number, toolCount = 0, sessionId = 's'): TurnRecord =>
  ({ cwd: '/a', sessionId, startedAt: startS * 1000, endedAt: endS * 1000, durationMs: (endS - startS) * 1000, toolCount, kind: 'done' });
const spans = (ts: readonly TurnRecord[]) => ts.map(t => [t.startedAt / 1000, t.endedAt / 1000]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jw-hist-'));

test('dropOverlaps removes the repeats v0.1.0 wrote and keeps the real turns', () => {
  // the shape found in real files: one start repeated every minute, with a real turn in between
  assert.deepEqual(spans(dropOverlaps([turn(0, 118), turn(0, 189), turn(0, 250), turn(2216, 2218, 18), turn(0, 2510), turn(2600, 2700, 3)])),
    [[0, 118], [2216, 2218], [2600, 2700]]);
  assert.deepEqual(spans(dropOverlaps([turn(0, 2390, 0), turn(0, 3632, 2)])), [[0, 3632]], 'the record with tool calls is the real one');
  assert.equal(dropOverlaps([turn(0, 100), turn(50, 150, 0, 'other')]).length, 2, 'different sessions may overlap');
  assert.equal(dropOverlaps([turn(0, 100), turn(100, 101), turn(101, 102)]).length, 3, 'back-to-back turns are not repeats');
});

test('an old history file is cleaned once, after a backup', () => {
  const dir = tmp(); const file = path.join(dir, 'history.json');
  const old = JSON.stringify({ version: 1, turns: [turn(0, 60), turn(0, 120), turn(200, 300, 4)] });
  fs.writeFileSync(file, old);
  assert.equal(new HistoryStore(dir).all().length, 2);
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(now.version, 2);
  assert.equal(now.turns.length, 2);
  const backups = () => fs.readdirSync(dir).filter(f => f.includes('before'));
  assert.equal(backups().length, 1);
  assert.equal(fs.readFileSync(path.join(dir, backups()[0]), 'utf8'), old);
  new HistoryStore(dir);
  assert.equal(backups().length, 1, 'not cleaned again');
});

test('two processes writing the same file keep each other\'s turns, and record a shared turn once', () => {
  const dir = tmp();
  const a = new HistoryStore(dir), b = new HistoryStore(dir);
  a.add(turn(0, 100, 2)); b.add(turn(0, 101, 2));     // the same turn, seen by both
  a.add(turn(200, 300, 1, 'x')); b.add(turn(200, 300, 1, 'y'));
  a.flush(); b.flush();
  assert.equal(new HistoryStore(dir).all().length, 3);
  const before = fs.statSync(path.join(dir, 'history.json')).mtimeMs;
  a.flush();
  assert.equal(fs.statSync(path.join(dir, 'history.json')).mtimeMs, before, 'nothing new: nothing written');
});
