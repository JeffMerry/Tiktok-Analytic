import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TikTokPublicCollector, type FetchText, type RunYtDlp } from '../src/collectors/tiktokPublic';
import { SyncService } from '../src/services/syncService';
import { SyncStore } from '../src/services/syncStore';
import { readSyncConfig } from '../src/services/syncConfig';
import { tiktokCollector, tiktokPublicConfig } from '../src/services/syncRuntime';
import { validateProductionConfig } from '../src/services/productionConfig';
import { SyncError } from '../src/services/syncTypes';
import { createDatabase } from './helpers/legacyFixture';

const embed = (user: Record<string, unknown>, handle = 'demo') => `<html><script id="__FRONTITY_CONNECT_STATE__" type="application/json">${
    JSON.stringify({ source: { data: { [`/embed/@${handle}`]: { userInfo: user } } } })}</script></html>`;
const user = { id: '6800000000000000001', uniqueId: 'demo', nickname: 'Demo', verified: true, followerCount: 582300, heartCount: 26800000,
    avatarThumbUrl: 'https://p16-sign.tiktokcdn.com/avatar.jpeg' };
const clip = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: 'clip ' + id, timestamp: 1797752554, duration: 70,
    view_count: 342100, like_count: 23600, comment_count: 35, repost_count: 902, save_count: 1102,
    thumbnails: [{ id: 'cover', url: 'https://p16-sign.tiktokcdn.com/cover.jpeg' }], ...extra });

function collector(options: { page?: { status: number; text: string }; ytdlp?: Awaited<ReturnType<RunYtDlp>> } = {}) {
    const urls: string[] = [], calls: string[][] = [];
    const fetchText: FetchText = async url => { urls.push(url); return options.page ?? { status: 200, text: embed(user) }; };
    const ytDlp: RunYtDlp = async args => {
        calls.push(args);
        return options.ytdlp ?? { code: 0, stderr: '', stdout: JSON.stringify({ entries: [clip('7721288380503297332'), null, clip('7700000000000000001', { like_count: null })] }) };
    };
    return { urls, calls, collector: new TikTokPublicCollector(fetchText, ytDlp) };
}

test('profile comes from the creator embed page and is marked as rounded', async () => {
    const { collector: c, urls } = collector();
    const profile = await c.profile('demo');
    assert.deepEqual(urls, ['https://www.tiktok.com/embed/@demo']);
    assert.deepEqual(profile, { handle: 'demo', platformId: '6800000000000000001', displayName: 'Demo',
        avatarUrl: 'https://p16-sign.tiktokcdn.com/avatar.jpeg', isVerified: true, followers: 582300, likes: 26800000, postsCount: null,
        extra: { rounded: ['followers', 'likes'], source: 'tiktok_embed' } });
    const code = (page: { status: number; text: string }) => collector({ page }).collector.profile('demo').then(() => 'ok', (e: SyncError) => e.code);
    assert.equal(await code({ status: 200, text: '<html>verify you are human</html>' }), 'UPSTREAM_REJECTED');
    assert.equal(await code({ status: 429, text: '' }), 'UPSTREAM_RATE_LIMIT');
    assert.equal(await code({ status: 200, text: embed({}) }), 'ACCOUNT_NOT_FOUND');
    assert.equal(await code({ status: 200, text: embed({ ...user, uniqueId: 'renamed' }) }), 'USERNAME_CHANGED');
});

test('yt-dlp lists every clip in one call; missing counters stay NULL and 429 stops the run', async () => {
    const { collector: c, calls } = collector();
    const page = await c.posts('demo', '0');
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.posts.map(p => [p.postId, p.views, p.likes, p.comments, p.shares, p.saves]),
        [['7721288380503297332', 342100, 23600, 35, 902, 1102], ['7700000000000000001', 342100, null, 35, 902, 1102]]);
    assert.equal(page.posts[0].publishedAt?.toISOString(), new Date(1797752554000).toISOString());
    assert.equal(page.posts[0].url, 'https://www.tiktok.com/@demo/video/7721288380503297332');
    assert.deepEqual(page.posts[0].extra, { rounded: ['views', 'likes'], source: 'yt-dlp' });
    assert.ok(calls[0].includes('--flat-playlist') && calls[0].includes('--sleep-requests'));
    assert.deepEqual(await c.posts('demo', 'next'), { posts: [], nextCursor: null });
    const code = (result: Awaited<ReturnType<RunYtDlp>>) => collector({ ytdlp: result }).collector.posts('demo', '0').then(() => 'ok', (e: SyncError) => e.code);
    assert.equal(await code({ code: 1, stdout: '', stderr: 'ERROR: HTTP Error 429: Too Many Requests' }), 'UPSTREAM_RATE_LIMIT');
    assert.equal(await code({ code: 1, stdout: '', stderr: 'ERROR: Unable to extract' }), 'UPSTREAM_UNAVAILABLE');
    assert.equal(await code({ code: 0, stdout: 'not json', stderr: '' }), 'INVALID_UPSTREAM_DATA');
    assert.equal(await code({ code: 0, stdout: JSON.stringify({ entries: [clip('bad id')] }), stderr: '' }), 'INVALID_UPSTREAM_DATA');
});

test('a public sync stores every clip with the rounded marker and completes the scan in one run', async () => {
    const { pg, database } = await createDatabase();
    try {
        const service = new SyncService(new SyncStore(database, 'tiktok'), collector().collector, { ...readSyncConfig({}), delayMs: 0 }, async () => {});
        const result = await service.run('demo', 'scheduler', 'rotating');
        assert.deepEqual([result.run?.status, result.run?.videos_processed, result.run?.api_requests, result.run?.sweep_completed], ['succeeded', 2, 2, true]);
        const rows = await pg.query<{ extra: unknown }>('SELECT extra FROM social.post_snapshots ORDER BY post_id');
        assert.deepEqual(rows.rows.map(row => row.extra), [{ rounded: ['views', 'likes'], source: 'yt-dlp' }, { rounded: ['views', 'likes'], source: 'yt-dlp' }]);
        const account = await pg.query('SELECT followers, posts_count, extra FROM social.account_snapshots');
        assert.deepEqual(account.rows, [{ followers: 582300, posts_count: null, extra: { rounded: ['followers', 'likes'], source: 'tiktok_embed' } }]);
    } finally { await pg.close(); }
});

test('TIKTOK_COLLECTOR picks the source and public mode needs no RapidAPI key', () => {
    assert.ok(tiktokCollector({}).constructor.name === 'TikwmProvider');
    assert.ok(tiktokCollector({ TIKTOK_COLLECTOR: 'public' }) instanceof TikTokPublicCollector);
    assert.throws(() => tiktokCollector({ TIKTOK_COLLECTOR: 'scraper' }));
    const env = { DATABASE_URL: 'postgres://db', ALLOWED_ORIGINS: 'https://dashboard.example-app.com', SYNC_SCHEDULER_MODE: 'internal',
        TRUST_PROXY_HOPS: '1', SYNC_API_TOKEN: 'k'.repeat(40), PUBLIC_API_URL: 'https://api.example-app.com/api' };
    assert.throws(() => validateProductionConfig(env), /RAPIDAPI_KEY/);
    assert.doesNotThrow(() => validateProductionConfig({ ...env, TIKTOK_COLLECTOR: 'public' }));
    assert.throws(() => validateProductionConfig({ ...env, TIKTOK_COLLECTOR: 'scraper' }), /TIKTOK_COLLECTOR/);
});

test('daily runs list only the newest clips; the full listing runs weekly and a 429 there retries next day', async () => {
    const { pg, database } = await createDatabase();
    try {
        const ids = Array.from({ length: 200 }, (_, i) => String(7700000000000000000n + BigInt(i)));
        const limits: number[] = [];
        let blockFull = true;
        const ytDlp: RunYtDlp = async args => {
            const limit = Number(args[args.indexOf('--playlist-end') + 1]);
            limits.push(limit);
            if (limit > 90 && blockFull) return { code: 1, stdout: '', stderr: 'ERROR: HTTP Error 429: Too Many Requests' };
            return { code: 0, stderr: '', stdout: JSON.stringify({ entries: ids.slice(0, limit).map(id => clip(id)) }) };
        };
        const store = new SyncStore(database, 'tiktok');
        const service = new SyncService(store, new TikTokPublicCollector(async () => ({ status: 200, text: embed(user) }), ytDlp),
            tiktokPublicConfig(readSyncConfig({}), {}), async () => {});
        const clips = async () => (await pg.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM social.posts')).rows[0].n;

        // First daily run: the newest 90 are saved even though TikTok blocks the full listing.
        const first = await service.run('demo', 'scheduler', 'rotating');
        assert.deepEqual([first.run?.status, first.run?.error_code, await clips()], ['partial', 'UPSTREAM_RATE_LIMIT', 90]);
        assert.equal((await store.status('demo')).state?.cursor, 'full');

        // Next day the full listing is retried and completes the scan.
        blockFull = false;
        await pg.exec(`UPDATE social.sync_state SET last_daily_date = NULL`);
        const second = await service.run('demo', 'scheduler', 'rotating');
        assert.deepEqual([second.run?.status, second.run?.sweep_completed, await clips()], ['succeeded', true, 200]);

        // Within the week only the newest clips are listed.
        await pg.exec(`UPDATE social.sync_state SET last_daily_date = NULL`);
        await service.run('demo', 'scheduler', 'rotating');
        assert.deepEqual(limits, [90, 3000, 90, 3000, 90]);
        assert.throws(() => tiktokPublicConfig(readSyncConfig({}), { TIKTOK_PUBLIC_FULL_SCAN_HOURS: '1' }));
    } finally { await pg.close(); }
});
