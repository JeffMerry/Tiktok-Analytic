import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';
import { RateLimiter, readSecurityConfig } from '../src/services/security';
import { validateProductionConfig } from '../src/services/productionConfig';
import type { DatabaseQuery } from '../src/config/db';

test('rate counters are shared across instances and expired identities are removed', async () => {
    const pg = new PGlite();
    try {
        await pg.exec(fs.readFileSync(path.resolve(__dirname, '../supabase/migrations/20261213020000_api_rate_limits.sql'), 'utf8'));
        const query = pg.query.bind(pg) as DatabaseQuery;
        const first = new RateLimiter(query), second = new RateLimiter(query);
        await pg.exec("INSERT INTO api_rate_limits VALUES('expired',NOW()-INTERVAL '1 day',1,NOW()-INTERVAL '23 hours')");
        assert.equal((await first.consume('sync', 'same-admin', 2, 3600)).allowed, true);
        assert.equal((await second.consume('sync', 'same-admin', 2, 3600)).allowed, true);
        const denied = await first.consume('sync', 'same-admin', 2, 3600);
        assert.equal(denied.allowed, false); assert.ok(denied.retryAfter > 0 && denied.retryAfter <= 3600);
        assert.equal((await first.consume('backfill', 'same-admin', 2, 3600)).allowed, true);
        assert.equal((await pg.query("SELECT * FROM api_rate_limits WHERE bucket_key='expired'")).rows.length, 0);
        const rows = (await pg.query<{ bucket_key: string }>('SELECT bucket_key FROM api_rate_limits')).rows;
        assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.bucket_key)));
    } finally { await pg.close(); }
});

test('production requires explicit HTTPS endpoints, long tokens, scheduler mode and origin policy', () => {
    const env = { DATABASE_URL: 'postgresql://not-used', RAPIDAPI_KEY: 'not-used', RAPIDAPI_HOST: 'service.p.rapidapi.com',
        PUBLIC_API_URL: 'https://api.company.com/api', ALLOWED_ORIGINS: 'https://dashboard.company.com',
        SYNC_API_TOKEN: 'admin-0123456789-abcdefghijklmnopqrstuvwxyz', CRON_API_TOKEN: 'cron-0123456789-abcdefghijklmnopqrstuvwxyz',
        SYNC_SCHEDULER_MODE: 'internal', TRUST_PROXY_HOPS: '1' };
    assert.equal(validateProductionConfig(env).schedulerMode, 'internal');
    for (const override of [
        { SYNC_API_TOKEN: '' }, { PUBLIC_API_URL: 'http://localhost:5001/api' }, { PUBLIC_API_URL: 'https://api.company.com/wrong' },
        { ALLOWED_ORIGINS: '*' }, { ALLOWED_ORIGINS: 'http://localhost:3000' }, { SYNC_SCHEDULER_MODE: '' },
        { PUBLIC_API_URL: 'https://[fd00::1]/api' }, { PUBLIC_API_URL: 'https://localhost./api' },
        { PUBLIC_API_URL: 'https://YOUR_BACKEND_DOMAIN/api' },
        { TRUST_PROXY_HOPS: 'true' }, { SYNC_SCHEDULER_MODE: 'external', CRON_API_TOKEN: env.SYNC_API_TOKEN },
    ]) assert.throws(() => validateProductionConfig({ ...env, ...override }));
    assert.throws(() => readSecurityConfig({ TRUST_PROXY_HOPS: '99' }));
});
