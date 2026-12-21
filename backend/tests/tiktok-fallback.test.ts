import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TikTokFallbackCollector } from '../src/collectors/tiktokFallback';
import { SyncService } from '../src/services/syncService';
import { SyncStore } from '../src/services/syncStore';
import { readSyncConfig } from '../src/services/syncConfig';
import { tiktokCollector } from '../src/services/syncRuntime';
import { validateProductionConfig } from '../src/services/productionConfig';
import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../src/services/syncTypes';
import { createDatabase } from './helpers/legacyFixture';

const profile = (followers: number, extra?: Record<string, unknown>): AccountProfile => ({
    handle: 'demo', displayName: 'Demo', avatarUrl: null, isVerified: false, followers, likes: 1000, postsCount: 3, extra });
const post = (id: string, views: number): PostSnapshot => ({
    postId: id, caption: 'clip', thumbnailUrl: null, duration: 10, publishedAt: new Date('2026-12-01T00:00:00Z'),
    views, likes: 1, comments: 0, shares: 0, saves: 0 });

/** A collector whose calls are recorded and whose failures can be switched on. */
function fake(name: string, pages: Record<string, PostPage>, followers: number) {
    const calls: string[] = [];
    let failure: SyncError | null = null;
    const collector: Collector = {
        async profile() { calls.push('profile'); if (failure) throw failure; return profile(followers, { source: name }); },
        async posts(_handle, cursor) { calls.push(`posts:${cursor}`); if (failure) throw failure; return pages[cursor] ?? { posts: [], nextCursor: null }; },
    };
    return { collector, calls, fail: (error: SyncError | null) => { failure = error; } };
}

async function setup() {
    const { pg, database } = await createDatabase();
    const rapid = fake('rapidapi', {
        '0': { posts: [post('7700000000000000001', 1234)], nextCursor: 'c1' },
        c1: { posts: [post('7700000000000000002', 2345)], nextCursor: 'c2' },
        c2: { posts: [post('7700000000000000003', 3456)], nextCursor: null },
    }, 582035);
    const backup = fake('tiktok_embed', { '0': { posts: [post('7700000000000000001', 1200)], nextCursor: 'full' } }, 582000);
    const config = { ...readSyncConfig({}), olderPages: 1, delayMs: 0 };
    const service = new SyncService(new SyncStore(database, 'tiktok'), new TikTokFallbackCollector(rapid.collector, backup.collector), config, async () => {});
    const cursor = async () => (await pg.query<{ cursor: string | null }>('SELECT cursor FROM social.sync_state')).rows[0]?.cursor;
    const followers = async () => Number((await pg.query<{ followers: string }>('SELECT followers FROM social.account_snapshots')).rows[0].followers);
    return { pg, rapid, backup, service, cursor, followers };
}

test('when RapidAPI works the public backup is never called', async () => {
    const { pg, rapid, backup, service, cursor, followers } = await setup();
    try {
        const result = await service.run('demo', 'manual', 'rotating');
        assert.equal(result.run?.status, 'succeeded');
        assert.deepEqual(rapid.calls, ['profile', 'posts:0', 'posts:c1']);
        assert.deepEqual(backup.calls, []);
        assert.equal(await cursor(), 'c2');
        assert.equal(await followers(), 582035);
    } finally { await pg.close(); }
});

test('a RapidAPI failure switches to the public backup, marks the run partial and keeps the older-clip cursor', async () => {
    const { pg, rapid, backup, service, cursor, followers } = await setup();
    try {
        await service.run('demo', 'manual', 'rotating');
        rapid.fail(new SyncError('UPSTREAM_RATE_LIMIT', 'quota'));
        rapid.calls.length = 0;
        const result = await service.run('demo', 'manual', 'rotating');
        assert.equal(result.run?.status, 'partial');
        assert.equal(result.run?.error_code, 'FALLBACK_SOURCE');
        assert.match(result.run?.error_message ?? '', /UPSTREAM_RATE_LIMIT/);
        assert.deepEqual(rapid.calls, ['profile', 'posts:0'], 'no older RapidAPI page is attempted');
        assert.deepEqual(backup.calls, ['profile', 'posts:0'], 'the backup lists only the newest clips');
        assert.equal(await cursor(), 'c2', 'the RapidAPI scan resumes where it stopped');
        assert.equal(await followers(), 582000);
        const views = await pg.query<{ views: string }>(`SELECT s.views FROM social.post_snapshots s JOIN social.posts p ON p.id=s.post_id
            WHERE p.platform_post_id='7700000000000000001'`);
        assert.equal(Number(views.rows[0].views), 1200);

        // The next day RapidAPI is back: exact numbers again and the scan continues from c2.
        rapid.fail(null);
        rapid.calls.length = 0;
        const recovered = await service.run('demo', 'manual', 'rotating');
        assert.equal(recovered.run?.status, 'succeeded');
        assert.deepEqual(rapid.calls, ['profile', 'posts:0', 'posts:c2']);
        assert.equal(await followers(), 582035);
    } finally { await pg.close(); }
});

test('a missing account is not hidden by the backup, and a failing backup reports the RapidAPI error', async () => {
    const { pg, rapid, backup, service } = await setup();
    try {
        rapid.fail(new SyncError('ACCOUNT_NOT_FOUND', 'gone'));
        const missing = await service.run('demo', 'manual', 'latest');
        assert.equal(missing.run?.error_code, 'ACCOUNT_NOT_FOUND');
        assert.deepEqual(backup.calls, []);

        rapid.fail(new SyncError('UPSTREAM_UNAVAILABLE', 'down'));
        backup.fail(new SyncError('UPSTREAM_COOLDOWN', 'resting'));
        const both = await service.run('demo', 'manual', 'latest');
        assert.deepEqual([both.run?.status, both.run?.error_code], ['failed', 'UPSTREAM_UNAVAILABLE']);
    } finally { await pg.close(); }
});

test('TIKTOK_PUBLIC_FALLBACK=1 wraps RapidAPI with the public backup; other values are rejected in production', () => {
    assert.ok(tiktokCollector({ TIKTOK_PUBLIC_FALLBACK: '1' }) instanceof TikTokFallbackCollector);
    assert.equal(tiktokCollector({ TIKTOK_PUBLIC_FALLBACK: '0' }).constructor.name, 'TikwmProvider');
    const env = { DATABASE_URL: 'postgres://db', ALLOWED_ORIGINS: 'https://dashboard.example-app.com', SYNC_SCHEDULER_MODE: 'internal',
        TRUST_PROXY_HOPS: '1', SYNC_API_TOKEN: 'k'.repeat(40), PUBLIC_API_URL: 'https://api.example-app.com/api',
        RAPIDAPI_KEY: 'key', RAPIDAPI_HOST: 'tiktok-scraper7.p.rapidapi.com' };
    assert.doesNotThrow(() => validateProductionConfig({ ...env, TIKTOK_PUBLIC_FALLBACK: '1' }));
    assert.throws(() => validateProductionConfig({ ...env, TIKTOK_PUBLIC_FALLBACK: 'yes' }), /TIKTOK_PUBLIC_FALLBACK/);
});
