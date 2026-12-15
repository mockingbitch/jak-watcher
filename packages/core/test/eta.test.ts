import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeEta, formatDuration, formatEta, isTrivialTurn } from '../src/eta';
import type { TurnRecord } from '../src/types';

const turn = (cwd: string, durationMs: number, kind: TurnRecord['kind'] = 'done'): TurnRecord =>
  ({ cwd, sessionId: 's', startedAt: 0, endedAt: durationMs, durationMs, toolCount: 1, kind });

test('computeEta needs 3 samples, prefers same project, ignores errors and trivial turns', () => {
  assert.equal(computeEta([turn('/a', 60000), turn('/a', 60000)], '/a'), undefined);
  const turns = [turn('/a', 60000), turn('/a', 120000), turn('/a', 240000), turn('/a', 1000), turn('/a', 999999, 'error'), turn('/b', 5000), turn('/b', 5000), turn('/b', 5000)];
  const a = computeEta(turns, '/a')!;
  assert.equal(a.n, 3);
  assert.equal(a.p50Ms, 120000);
  assert.equal(a.p90Ms, 240000);
  // unknown project falls back to the global pool (needs 5+ samples)
  const c = computeEta(turns, '/c')!;
  assert.equal(c.n, 6);
  assert.equal(computeEta(turns.slice(0, 4), '/c'), undefined);
});

test('trivial turns (no tools, short) are excluded from ETA', () => {
  const t = (d: number, tools: number): TurnRecord => ({ cwd: '/a', sessionId: 's', startedAt: 0, endedAt: d, durationMs: d, toolCount: tools, kind: 'done' });
  assert.equal(isTrivialTurn(t(5000, 0)), true);
  assert.equal(isTrivialTurn(t(5000, 1)), false);
  assert.equal(isTrivialTurn(t(120000, 0)), false);
  assert.equal(computeEta([t(5000, 0), t(6000, 0), t(7000, 0)], '/a'), undefined);
  assert.equal(computeEta([t(50000, 1), t(60000, 2), t(70000, 1)], '/a')?.p50Ms, 60000);
});

test('format helpers', () => {
  assert.equal(formatDuration(5000), '5s');
  assert.equal(formatDuration(125000), '2m05s');
  assert.equal(formatDuration(3_660_000), '1h01m');
  assert.equal(formatEta(undefined), '—');
  assert.equal(formatEta({ p50Ms: 240000, p90Ms: 540000, n: 5 }), '~4m (2m–9m)');
  assert.match(formatEta({ p50Ms: 240000, p90Ms: 540000, n: 5 }, 600000), /lâu hơn/);
});
