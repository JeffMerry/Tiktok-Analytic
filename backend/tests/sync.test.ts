import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { SyncStore } from '../src/services/syncStore';
import { SyncService } from '../src/services/syncService';
import { readSyncConfig, normalizeUsername } from '../src/services/syncConfig';
import { type Collector, LeaseLostError, type PostSnapshot, SyncBusyError, SyncError } from '../src/services/syncTypes';
import { TikwmProvider, parseVideo } from '../src/collectors/tiktok';
import { syncAllAccounts, startCronJobs } from '../src/services/scheduler';
import { createDatabase } from './helpers/legacyFixture';
import { checkSyncSchema } from '../src/checkSyncSchema';

const config = { ...readSyncConfig({}), olderPages: 1, backfillPages: 1, delayMs: 0 };
const profile = (postsCount = 1) => ({ handle: 'demo', displayName: 'Demo', avatarUrl: '', isVerified: false, followers: 10, likes: 20, postsCount });
const video = (id: string, views = 100): PostSnapshot => ({ postId: id, caption: id, thumbnailUrl: '', duration: 10,
    publishedAt: new Date('2026-01-01T00:00:00Z'), views, likes: 10, comments: 1, shares: 2, saves: 0 });
const provider = (): Collector => ({ profile: async () => profile(), posts: async () => ({ posts: [video('one')], nextCursor: null }) });
/** The store rejects a negative counter, which stands in for any storage failure in the middle of a page. */
const UNSTORABLE = -1;

async function fixture(work: (pg: PGlite, store: SyncStore, service: (upstream: Collector) => SyncService) => Promise<void>) {
    const { pg, database } = await createDatabase();
    const store = new SyncStore(database, 'tiktok');
    try { await work(pg, store, upstream => new SyncService(store, upstream, config, async () => {})); }
    finally { await pg.close(); }
}

test('successful sync records committed progress and backend completion time', () => fixture(async (pg, store, service) => {
    const result = await service(provider()).run('@Demo', 'manual', 'latest');
    assert.equal(result.run?.status, 'succeeded');
    assert.equal(result.run?.videos_processed, 1);
    assert.equal(result.run?.pages_processed, 1);
    assert.equal(result.run?.api_requests, 2);
    const status = await store.status('demo');
    assert.equal(status.running, false);
    assert.equal(new Date(status.state!.last_success_at!).getTime(), new Date(result.run!.finished_at!).getTime());
    assert.equal((await pg.query('SELECT * FROM social.post_snapshots')).rows.length, 1);
    // A second sync on the same Bangkok date replaces that date's snapshot instead of adding one.
    await service(provider()).run('demo', 'manual', 'latest');
    assert.equal((await pg.query('SELECT * FROM social.post_snapshots')).rows.length, 1);
    assert.equal((await pg.query('SELECT * FROM social.account_snapshots')).rows.length, 1);
}));

test('a concurrent manual/cron request cannot acquire the same normalized channel', () => fixture(async (_pg, _store, service) => {
    let entered!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const upstream = provider();
    upstream.posts = async () => { entered(); await gate; return { posts: [video('one')], nextCursor: null }; };
    const first = service(upstream).run('Demo', 'manual', 'latest');
    await ready;
    try { await assert.rejects(service(provider()).run('@DEMO', 'cron', 'rotating'), SyncBusyError); }
    finally { resume(); }
    assert.equal((await first).run?.status, 'succeeded');
}));

test('profile-only partial sync does not replace the last successful timestamp', () => fixture(async (_pg, store, service) => {
    await service(provider()).run('demo', 'manual', 'latest');
    const before = (await store.status('demo')).state!.last_success_at;
    const upstream = provider();
    upstream.posts = async () => { throw new SyncError('UPSTREAM_RATE_LIMIT', 'โควตาหมด'); };
    const result = await service(upstream).run('demo', 'manual', 'latest');
    assert.equal(result.run?.status, 'partial');
    assert.equal(result.run?.profile_saved, true);
    assert.equal(result.run?.videos_processed, 0);
    assert.equal(result.run?.error_code, 'UPSTREAM_RATE_LIMIT');
    assert.equal(new Date((await store.status('demo')).state!.last_success_at!).getTime(), new Date(before!).getTime());
}));

test('failure before the profile is saved is recorded as failed with no success timestamp', () => fixture(async (_pg, store, service) => {
    const upstream = provider();
    upstream.profile = async () => { throw new SyncError('UPSTREAM_UNAVAILABLE', 'เชื่อมต่อไม่ได้'); };
    const result = await service(upstream).run('demo', 'manual', 'latest');
    assert.equal(result.run?.status, 'failed');
    assert.equal(result.run?.api_requests, 1);
    assert.equal((await store.status('demo')).state?.last_success_at, null);
}));

test('background acceptance precedes completion and a later failure remains visible', () => fixture(async (_pg, store, service) => {
    let entered!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const upstream = provider();
    upstream.posts = async () => { entered(); await gate; throw new SyncError('UPSTREAM_UNAVAILABLE', 'บริการไม่พร้อม'); };
    const accepted = await service(upstream).start('demo', 'manual', 'latest');
    assert.equal(accepted.accepted, true); assert.ok(accepted.runId);
    await ready;
    assert.equal((await store.status('demo')).running, true);
    resume();
    for (let attempt = 0; attempt < 100; attempt++) {
        const status = await store.status('demo');
        if (!status.running) {
            assert.equal(status.history[0].status, 'partial');
            assert.equal(status.state?.last_success_at, null);
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Background job did not finish');
}));

test('an empty response for a channel that reports posts cannot count as a completed scan', () => fixture(async (_pg, store, service) => {
    const upstream = provider();
    upstream.posts = async () => ({ posts: [], nextCursor: null });
    const result = await service(upstream).run('demo', 'manual', 'latest');
    assert.equal(result.run?.status, 'partial');
    assert.equal(result.run?.error_code, 'EMPTY_VIDEO_RESPONSE');
    assert.equal((await store.status('demo')).state?.last_full_scan_at, null);
}));

test('metadata, snapshot and progress commit together or all roll back', () => fixture(async (pg, _store, service) => {
    const upstream = provider();
    upstream.posts = async () => ({ posts: [video('broken', UNSTORABLE)], nextCursor: null });
    const result = await service(upstream).run('demo', 'manual', 'latest');
    assert.equal(result.run?.status, 'partial');
    assert.equal(result.run?.videos_processed, 0);
    assert.equal((await pg.query('SELECT * FROM social.posts')).rows.length, 0);
    assert.equal((await pg.query('SELECT * FROM social.post_snapshots')).rows.length, 0);
}));

test('bounded rotation resumes the saved cursor and successful daily runs are deduplicated', () => fixture(async (_pg, store, service) => {
    const calls: string[] = [];
    const upstream: Collector = {
        profile: async () => profile(4),
        posts: async (_username, cursor) => {
            calls.push(cursor);
            const index = cursor === '0' ? 0 : Number(cursor.slice(1));
            return { posts: [video(String(index))], nextCursor: index < 3 ? `c${index + 1}` : null };
        },
    };
    const worker = service(upstream);
    assert.equal((await worker.run('demo', 'scheduler', 'rotating')).run?.videos_processed, 2);
    assert.equal((await store.status('demo')).state?.cursor, 'c2');
    assert.equal((await worker.run('demo', 'cron', 'rotating')).skipped, true);
    assert.deepEqual(calls, ['0', 'c1']);
    await worker.run('demo', 'backfill', 'backfill');
    assert.equal((await store.status('demo')).state?.cursor, 'c3');
    const completed = await worker.run('demo', 'backfill', 'backfill');
    assert.equal(completed.run?.sweep_completed, true);
    assert.ok((await store.status('demo')).state?.last_full_scan_at);
    assert.deepEqual(calls, ['0', 'c1', '0', 'c2', '0', 'c3']);
    // Explicit backfill can start another bounded sweep without waiting for the scheduled cooldown.
    await worker.run('demo', 'backfill', 'backfill');
    assert.deepEqual(calls.slice(-2), ['0', 'c1']);
}));

test('a failed page does not advance its cursor and retries can finish it', () => fixture(async (_pg, store, service) => {
    let broken = true;
    const upstream: Collector = {
        profile: async () => profile(3),
        posts: async (_username, cursor) => cursor === '0'
            ? { posts: [video('one')], nextCursor: 'older' }
            : { posts: [video('two'), video('three', broken ? UNSTORABLE : 200)], nextCursor: null },
    };
    const first = await service(upstream).run('demo', 'scheduler', 'rotating');
    assert.equal(first.run?.status, 'partial');
    assert.equal(first.run?.videos_processed, 2);
    assert.equal((await store.status('demo')).state?.cursor, 'older');
    broken = false;
    assert.equal((await service(upstream).run('demo', 'scheduler', 'rotating')).run?.status, 'succeeded');
    assert.equal((await store.status('demo')).state?.cursor, null);
}));

test('expired work is visible as interrupted and cannot write after a new worker takes over', () => fixture(async (pg, store) => {
    const old = (await store.acquire('demo', 'manual', 'latest'))!;
    await pg.exec(`UPDATE social.sync_state SET lease_expires_at=NOW()-INTERVAL '1 minute'`);
    const expired = await store.status('demo');
    assert.equal(expired.running, false);
    assert.equal(expired.history[0].error_code, 'INTERRUPTED');
    const replacement = (await store.acquire('demo', 'manual', 'latest'))!;
    await assert.rejects(store.saveProfile(old.accountId, old.id, profile()), LeaseLostError);
    await store.saveProfile(replacement.accountId, replacement.id, profile());
    assert.equal((await pg.query('SELECT * FROM social.accounts')).rows.length, 1);
    const oldRow = await pg.query<{ status: string; error_code: string }>('SELECT status,error_code FROM social.sync_runs WHERE id=$1', [old.id]);
    assert.deepEqual(oldRow.rows[0], { status: 'failed', error_code: 'INTERRUPTED' });
}));

test('duplicate pagination terminates with a partial result and a restart cursor', () => fixture(async (_pg, store, service) => {
    const upstream: Collector = { profile: async () => profile(3), posts: async () => ({ posts: [video('one')], nextCursor: 'repeat' }) };
    const result = await service(upstream).run('demo', 'scheduler', 'rotating');
    assert.equal(result.run?.status, 'partial');
    assert.equal(result.run?.error_code, 'INVALID_PAGINATION');
    assert.equal(result.run?.api_requests, 3);
    assert.equal((await store.status('demo')).state?.cursor, 'repeat');
}));

test('configuration rejects unsafe budgets and usernames are normalized', () => {
    assert.equal(readSyncConfig({}).schedulerMode, 'internal');
    assert.throws(() => readSyncConfig({ SYNC_SCHEDULER_MODE: 'both' }));
    assert.throws(() => readSyncConfig({ SYNC_BACKFILL_PAGES_PER_RUN: '999' }));
    assert.equal(normalizeUsername(' @DEMO '), 'demo');
    assert.throws(() => normalizeUsername('bad/name'));
});

test('upstream parsing preserves real zero counts and rejects missing measurements', async () => {
    const raw = { video_id: 'one', create_time: 1700000000, play_count: 0, digg_count: 0, comment_count: 0, share_count: 0 };
    assert.equal(parseVideo(raw).views, 0);
    assert.throws(() => parseVideo({ ...raw, play_count: undefined }));
    const upstream = new TikwmProvider({ get: async () => ({ data: { data: { videos: [raw], hasMore: 1, cursor: '0' } } }) } as ConstructorParameters<typeof TikwmProvider>[0]);
    await assert.rejects(upstream.posts('demo', '0'), (error: unknown) => error instanceof SyncError && error.code === 'INVALID_PAGINATION');
});

test('TikWM pages accept appended pinned clips without accepting oversized regular pages', async () => {
    const makeVideo = (id: number, pinned: boolean) => ({ video_id: String(id), create_time: 1700000000,
        play_count: 0, digg_count: 0, comment_count: 0, share_count: 0, is_top: pinned ? 1 : 0 });
    const videos = Array.from({ length: 33 }, (_, id) => makeVideo(id, id >= 30));
    const client = { get: async () => ({ data: { code: 0, data: { videos, hasMore: true, cursor: 'next' } } }) } as ConstructorParameters<typeof TikwmProvider>[0];
    const parsed = await new TikwmProvider(client).posts('demo', '0');
    assert.equal(parsed.posts.length, 33);
    assert.equal(parsed.nextCursor, 'next');
    videos[30].is_top = 0;
    await assert.rejects(new TikwmProvider(client).posts('demo', '0'), (error: unknown) => error instanceof SyncError && error.code === 'INVALID_UPSTREAM_DATA');
});

test('the scheduler continues other accounts after one fails and skips platforms without a collector', async () => {
    const visited: string[] = [];
    await syncAllAccounts({ tiktok: { run: async handle => {
        visited.push(String(handle));
        if (handle === 'broken') throw new Error('failed');
        return { skipped: true, run: null, profile: null };
    } } }, (async () => ({ rows: [{ platform: 'tiktok', handle: 'broken' }, { platform: 'instagram', handle: 'later' },
        { platform: 'tiktok', handle: 'working' }] })) as Parameters<typeof syncAllAccounts>[1]);
    assert.deepEqual(visited, ['broken', 'working']);
});

test('scheduler modes disable duplicate scheduling and internal jobs use Thai wall-clock time', () => fixture(async (_pg, store) => {
    const emptyQuery = (async () => ({ rows: [] })) as Parameters<typeof startCronJobs>[1];
    for (const schedulerMode of ['external', 'off'] as const) {
        const worker = new SyncService(store, provider(), { ...config, schedulerMode });
        assert.equal(startCronJobs({ tiktok: worker, config: worker.config }, emptyQuery), null);
    }
    const worker = new SyncService(store, provider(), config);
    const task = startCronJobs({ tiktok: worker, config: worker.config }, emptyQuery)!;
    try {
        const next = task.getNextRun();
        assert.ok(next);
        assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(next), '00:05');
    } finally { await task.destroy(); }
}));

test('startup refuses a database without the sync migration', async () => {
    await assert.rejects(checkSyncSchema((async () => ({ rows: [{ runs: null, state: null }] })) as Parameters<typeof checkSyncSchema>[0]), /Sync schema missing/);
    await checkSyncSchema((async () => ({ rows: [{ runs: 'social.sync_runs', state: 'social.sync_state', rates: 'api_rate_limits', creators: 'social.creators' }] })) as Parameters<typeof checkSyncSchema>[0]);
});
