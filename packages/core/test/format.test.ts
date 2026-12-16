import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration } from '../src/format';

test('formatDuration', () => {
  assert.equal(formatDuration(5000), '5s');
  assert.equal(formatDuration(125000), '2m05s');
  assert.equal(formatDuration(3_660_000), '1h01m');
  assert.equal(formatDuration(-1), '—');
});
