import assert from 'node:assert/strict';
import test from 'node:test';
import { legacyCounter } from '../src/multiplatform/contracts';
import { multiplatformFixture as fixture } from './fixtures/multiplatform';

test('legacy counters preserve NULL, zero and BIGINT precision without claiming exactness', () => {
  assert.deepEqual(legacyCounter(null), { value: null, status: 'legacy_unknown' });
  assert.deepEqual(legacyCounter(0), { value: '0', status: 'legacy_unknown' });
  assert.deepEqual(legacyCounter(42), { value: '42', status: 'legacy_unknown' });
  assert.deepEqual(legacyCounter('9007199254740993'), { value: '9007199254740993', status: 'legacy_unknown' });
  assert.equal(legacyCounter('9223372036854775807').value, '9223372036854775807');
});

test('legacy counters reject invalid, lossy and out-of-range inputs', () => {
  for (const value of [-1, '-1', 1.5, '1.5', Number.MAX_SAFE_INTEGER + 1,
    '9223372036854775808', NaN, Infinity, undefined, true, false, '', ' ',
    ' 1', '1 ', '+1', '1e3', '0x10', [], {}, new Number(1), 1n]) {
    assert.throws(() => legacyCounter(value), undefined, `must reject ${String(value)}`);
  }
});

test('legacy counter validation never coerces caller objects', () => {
  let coerced = false;
  const input = { toString() { coerced = true; return '12'; }, valueOf() { coerced = true; return 12; } };
  assert.throws(() => legacyCounter(input));
  assert.equal(coerced, false);
});

test('fixture covers tenant boundaries, platform identities and incomplete intraday history', () => {
  assert.equal(new Set(fixture.workspaces.map(row => row.id)).size, 2);
  assert.equal(new Set(fixture.creators.map(row => row.workspace_id)).size, 2);
  const [first, second] = fixture.publications;
  assert.equal(first.external_publication_id, second.external_publication_id);
  assert.notEqual(first.platform, second.platform);
  assert.equal(first.published_at, null);
  const [early, late] = fixture.publicationObservations;
  assert.equal(early.publication_id, late.publication_id);
  assert.equal(early.observed_at.slice(0, 10), late.observed_at.slice(0, 10));
  assert.ok(Date.parse(early.observed_at) < Date.parse(late.observed_at));
  assert.deepEqual(legacyCounter(early.comments), { value: null, status: 'legacy_unknown' });
  assert.equal(legacyCounter(early.views).value, '9007199254740993');
});
