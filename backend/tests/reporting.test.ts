import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGrowth, parseDays, reportingDate, summarize, HistoryRow } from '../src/services/reporting';

test('Thai reporting day changes at 17:00 UTC, regardless of host timezone', () => {
    assert.equal(reportingDate(new Date('2026-12-12T16:59:59Z')), '2026-12-12');
    assert.equal(reportingDate(new Date('2026-12-12T17:00:00Z')), '2026-12-13');
    assert.equal(reportingDate(new Date('2026-12-31T17:00:00Z')), '2027-01-01');
});

test('rejects malformed, repeated and unbounded reporting periods', () => {
    assert.equal(parseDays(undefined), 30);
    for (const days of ['7', '30', '90', '365']) assert.equal(parseDays(days), Number(days));
    for (const bad of ['0', '-1', '366', '7abc', '1.5', '', ['7', '30'], {}]) assert.throws(() => parseDays(bad));
});

const row = (date: string, followers: number, views: number | null): HistoryRow => ({
    record_date: date, followers, total_likes: followers * 2, video_count: 2, total_views: views,
});

test('compares observed endpoints across missing days and preserves actual daily views', () => {
    const result = buildGrowth([row('2026-12-07', 100, 1000), row('2026-12-13', 110, 1400)], 7);
    assert.deepEqual(result.chartData.map(point => point.views), [1000, 1400]);
    assert.equal(result.summary.followers.diff, 10);
    assert.equal(result.summary.followers.percent, 10);
    assert.equal(result.summary.views.diff, 400);
    assert.equal(result.summary.views.percent, 40);
    assert.equal(result.coverage.observedDays, 2);
    assert.equal(result.chartData[1].date, '2026-12-13');
});

test('missing views and first-day tracking cannot become fictional zero growth', () => {
    const partial = buildGrowth([row('2026-12-07', 100, null), row('2026-12-13', 110, 1400)], 7);
    assert.equal(partial.chartData[0].views, null);
    assert.equal(partial.summary.views.diff, null);
    assert.equal(partial.summary.followers.diff, 10);
    const firstDay = buildGrowth([row('2026-12-13', 110, 1400)], 30);
    assert.equal(firstDay.chartData.length, 1);
    assert.equal(firstDay.summary.views.current, 1400);
    assert.equal(firstDay.summary.views.diff, null);
    assert.equal(firstDay.summary.followers.percent, null);
    assert.equal(buildGrowth([], 30).summary.followers.current, null);
});

test('zero baselines, declines and unchanged counts have distinct meanings', () => {
    assert.deepEqual(summarize(0, 10), { current: 10, diff: 10, percent: null });
    assert.deepEqual(summarize(100, 90), { current: 90, diff: -10, percent: -10 });
    assert.deepEqual(summarize(100, 100), { current: 100, diff: 0, percent: 0 });
});
