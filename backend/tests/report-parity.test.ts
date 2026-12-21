import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import { createAnalyticsRouter } from '../src/routes/analytics';
import { createDatabase, seedLegacy } from './helpers/legacyFixture';

/**
 * Golden outputs were captured from the reports that read the original TikTok tables
 * (channels, videos, channel_daily_stats, video_stats) before they moved to the social schema.
 * The same legacy fixture must produce the same reports after import. Regenerate only on purpose:
 *   $env:UPDATE_GOLDEN='1'; npx tsx --test tests/report-parity.test.ts
 */
const goldenFile = path.resolve(__dirname, 'fixtures/report-golden.json');
const now = new Date('2026-12-14T03:00:00Z');

const requests = [
    ...['fixture', 'other', 'missing'].flatMap(user => [1, 2, 7, 30, 90].map(days => `/overview/${user}?days=${days}`)),
    ...[7, 30, 90, 190].flatMap(days => [`/growth/fixture?days=${days}`, `/channel/fixture?days=${days}`]),
    '/growth/other?days=7', '/channel/other?days=7', '/channel/missing',
    '/videos/fixture', '/videos/fixture?sortBy=views_count&order=ASC', '/videos/fixture?sortBy=likes_count&order=DESC&limit=2&page=2',
    '/videos/fixture?sortBy=comments_count', '/videos/fixture?sortBy=shares_count', '/videos/fixture?search=dance', '/videos/other', '/videos/missing',
    '/trends/fixture', '/trends/other',
    '/best-time/fixture', '/best-time/other', '/best-time/missing',
    '/calendar/fixture', '/calendar/fixture?year=2026&month=11', '/calendar/fixture?year=2026&month=1', '/calendar/other?year=2026&month=12',
    '/calendar/fixture?year=1999&month=1', '/calendar/missing',
];

/**
 * Compare meaning, not driver encoding: BIGINT/NUMERIC may arrive as strings from node-postgres.
 * Overview snapshot entries once carried the video_stats row id. Only one sample per day survives
 * the import, so that internal id is not part of the contract and is left out of the comparison.
 */
function normalize(value: unknown, key = ''): unknown {
    if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    if (Array.isArray(value)) return value.map(item => normalize(item));
    if (value && typeof value === 'object') {
        const entries = Object.entries(value).map(([k, v]) => [k, normalize(v, k)] as const);
        if (key === 'snapshots') return Object.fromEntries(entries.map(([day, counters]) => [day,
            counters && typeof counters === 'object' ? Object.fromEntries(Object.entries(counters).filter(([field]) => field !== 'id')) : counters]));
        return Object.fromEntries(entries);
    }
    return value;
}

test('reports from imported data match the reports from the original TikTok tables', async () => {
    const { pg, query } = await createDatabase();
    let server: Server | undefined;
    try {
        await seedLegacy(query);
        await query('SELECT social.import_legacy_tiktok()');
        const app = express().use('/', createAnalyticsRouter(query, {
            now: () => now, limiter: { consume: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) },
        }));
        server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const actual: Record<string, unknown> = {};
        for (const request of requests) {
            const response = await fetch(base + request);
            actual[request] = { status: response.status, body: normalize(await response.json()) };
        }
        if (process.env.UPDATE_GOLDEN === '1') {
            fs.mkdirSync(path.dirname(goldenFile), { recursive: true });
            fs.writeFileSync(goldenFile, JSON.stringify(actual, null, 1) + '\n');
        }
        const golden = normalize(JSON.parse(fs.readFileSync(goldenFile, 'utf8'))) as Record<string, unknown>;
        for (const request of requests) assert.deepEqual(actual[request], golden[request], request);
    } finally {
        if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
        await pg.close();
    }
});
