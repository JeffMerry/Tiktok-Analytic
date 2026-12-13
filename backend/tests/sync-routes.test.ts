import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { createSyncRouter } from '../src/routes/sync';
import { readSyncConfig } from '../src/services/syncConfig';
import { SyncService } from '../src/services/syncService';
import { SyncBusyError } from '../src/services/syncTypes';
import { readSecurityConfig } from '../src/services/security';

const adminToken = 'test-admin-0123456789-abcdefghijklmnopqrstuvwxyz';
const cronToken = 'test-cron-0123456789-abcdefghijklmnopqrstuvwxyz';
const security = readSecurityConfig({ SYNC_API_TOKEN: adminToken, CRON_API_TOKEN: cronToken });
let limited = false;
let unavailable = false;
const limiter = { consume: async () => { if (unavailable) throw new Error('database unavailable'); return { allowed: !limited, remaining: 1, retryAfter: 60 }; } };
const fetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, {
    ...init, headers: { Authorization: `Bearer ${String(input).includes('/cron/') ? cronToken : adminToken}` },
});

const config = readSyncConfig({});
const run = {
    id: 'run-id', username: 'demo', source: 'manual' as const, mode: 'latest' as const, status: 'succeeded' as const,
    report_date: '2026-12-13', started_at: '2026-12-13T00:00:00Z', finished_at: '2026-12-13T00:00:01Z',
    profile_saved: true, videos_processed: 1, pages_processed: 1, api_requests: 2, sweep_completed: false,
    error_code: null, error_message: null,
};
let called = false;
let execute: SyncService['run'];
let base: string, server: Server;
const service: Pick<SyncService, 'start' | 'status' | 'config'> = {
    config,
    start: async (...args) => {
        called = true;
        const result = await execute(...args);
        return { accepted: !result.skipped, skipped: result.skipped, runId: result.run?.id ?? null };
    },
    status: async username => ({ username: String(username), running: false, lastSuccessfulAt: null, lastFullScanAt: null,
        olderScanPending: false, latestRun: null, history: [], scheduler: { mode: config.schedulerMode, schedule: config.schedule, timeZone: 'Asia/Bangkok' } }),
};
before(async () => {
    const app = express(); app.use('/api', createSyncRouter(service, security, limiter));
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    base = `http://127.0.0.1:${address.port}/api`;
});
after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('internal mode refuses external cron rather than starting two schedulers', async () => {
    config.schedulerMode = 'internal'; called = false;
    const response = await fetch(base + '/cron/daily-sync/demo');
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'EXTERNAL_CRON_DISABLED');
    assert.equal(called, false);
});

test('manual POST acknowledges a durable run without claiming completion and normalizes usernames', async () => {
    execute = async (username, source, mode) => {
        assert.equal(username, 'demo'); assert.equal(source, 'manual'); assert.equal(mode, 'latest');
        return { skipped: false, run, profile: null };
    };
    const response = await fetch(base + '/track/@DEMO', { method: 'POST' });
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.success, false); assert.equal(body.accepted, true); assert.equal(body.runId, run.id);
});

test('acceptance alone never claims a successful sync', async () => {
    for (const status of ['partial', 'failed'] as const) {
        execute = async () => ({ skipped: false, run: { ...run, status, error_message: 'upstream unavailable' }, profile: null });
        const response = await fetch(base + '/track/demo', { method: 'POST' });
        assert.equal(response.status, 202);
        const body = await response.json(); assert.equal(body.success, false); assert.equal(body.accepted, true);
    }
});

test('overlap returns 409 and a storage outage returns a sanitized 503', async () => {
    execute = async () => { throw new SyncBusyError(); };
    assert.equal((await fetch(base + '/track/demo')).status, 409);
    execute = async () => { throw new Error('secret DATABASE_URL should not leak'); };
    const response = await fetch(base + '/track/demo');
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes('secret DATABASE_URL'));
});

test('external cron skips already completed daily work and keeps its response compact', async () => {
    config.schedulerMode = 'external';
    execute = async (_username, source, mode) => {
        assert.equal(source, 'cron'); assert.equal(mode, 'rotating');
        return { skipped: true, run: null, profile: null };
    };
    const response = await fetch(base + '/cron/daily-sync?username=demo');
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true, accepted: false, skipped: true, runId: null });
});

test('status reports no invented success time and malformed usernames are rejected', async () => {
    const response = await fetch(base + '/sync/demo');
    assert.equal(response.status, 200); assert.equal((await response.json()).data.lastSuccessfulAt, null);
    assert.equal((await fetch(base + '/track/bad%20name')).status, 400);
});

test('missing, wrong, query-string and cross-role credentials cannot start work', async () => {
    config.schedulerMode = 'external';
    for (const [path, headers] of [
        ['/track/demo', {}], ['/track/demo?token=' + adminToken, {}],
        ['/track/demo', { Authorization: 'Bearer wrong' }],
        ['/track/demo', { Authorization: 'Bearer ' + cronToken }],
        ['/cron/daily-sync/demo', { Authorization: 'Bearer ' + adminToken }],
    ] as const) {
        called = false;
        const response = await globalThis.fetch(base + path, { method: 'GET', headers });
        assert.equal(response.status, 401);
        assert.equal(called, false);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
});

test('rate limits reject jobs with Retry-After', async () => {
    called = false; limited = true;
    try {
        const response = await fetch(base + '/track/demo', { method: 'POST' });
        assert.equal(response.status, 429);
        assert.equal(response.headers.get('retry-after'), '60');
        assert.equal(called, false);
    } finally { limited = false; }
});

test('unavailable rate-limit storage fails closed without starting work', async () => {
    unavailable = true; called = false;
    try {
        const response = await fetch(base + '/track/demo', { method: 'POST' });
        assert.equal(response.status, 503);
        assert.equal(called, false);
    } finally { unavailable = false; }
});
