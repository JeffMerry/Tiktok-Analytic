import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseCooldown } from '../src/services/cooldown';
import { TikTokPublicCollector, type RunYtDlp } from '../src/collectors/tiktokPublic';
import { SyncService } from '../src/services/syncService';
import { SyncStore } from '../src/services/syncStore';
import { readSyncConfig } from '../src/services/syncConfig';
import { tiktokPublicConfig } from '../src/services/syncRuntime';
import { startCronJobs } from '../src/services/scheduler';
import { SyncError } from '../src/services/syncTypes';
import { createDatabase } from './helpers/legacyFixture';

const embed = `<script id="__FRONTITY_CONNECT_STATE__" type="application/json">${JSON.stringify({ source: { data: { '/embed/@demo': {
    userInfo: { uniqueId: 'demo', nickname: 'Demo', followerCount: 10, heartCount: 20 } } } } })}</script>`;
const listing = JSON.stringify({ entries: [{ id: '7700000000000000001', timestamp: 1797752554, view_count: 1, like_count: 1, comment_count: 0, repost_count: 0, save_count: 0 }] });
const hoursAhead = async (query: (sql: string) => Promise<{ rows: { h: number }[] }>) =>
    Math.round((await query(`SELECT EXTRACT(EPOCH FROM blocked_until - now()) / 3600 AS h FROM social.upstream_cooldowns`)).rows[0].h);

test('a 429 rests the source for 6, 12, then 24 hours and a success resets the streak', async () => {
    const { pg, query } = await createDatabase();
    try {
        const cooldown = new DatabaseCooldown(query, 'tiktok_public');
        await cooldown.assertOpen();
        for (const expected of [6, 12, 24, 24]) {
            await cooldown.blocked();
            assert.equal(await hoursAhead(query as never), expected);
        }
        await assert.rejects(cooldown.assertOpen(), (error: unknown) => error instanceof SyncError && error.code === 'UPSTREAM_COOLDOWN');
        await cooldown.succeeded();
        await pg.exec(`UPDATE social.upstream_cooldowns SET blocked_until = now() - interval '1 minute'`);
        await cooldown.assertOpen();
        await cooldown.blocked();
        assert.equal(await hoursAhead(query as never), 6, 'after a success the next 429 starts again at 6 hours');
    } finally { await pg.close(); }
});

test('while resting the collector sends nothing to TikTok, and each listing uses a random 4–8 s spacing', async () => {
    const { pg, query } = await createDatabase();
    try {
        let fetches = 0;
        const sleeps: number[] = [];
        let status = 429;
        const ytDlp: RunYtDlp = async args => {
            sleeps.push(Number(args[args.indexOf('--sleep-requests') + 1]));
            return { code: 0, stdout: listing, stderr: '' };
        };
        const randoms = [0, 0.999, 0.5];
        const collector = new TikTokPublicCollector(async () => { fetches++; return { status, text: embed }; }, ytDlp,
            new DatabaseCooldown(query, 'tiktok_public'), () => randoms.shift() ?? 0.5);
        await assert.rejects(collector.profile('demo'), (error: unknown) => error instanceof SyncError && error.code === 'UPSTREAM_RATE_LIMIT');
        status = 200;
        await assert.rejects(collector.profile('demo'), (error: unknown) => error instanceof SyncError && error.code === 'UPSTREAM_COOLDOWN');
        await assert.rejects(collector.posts('demo', '0'), (error: unknown) => error instanceof SyncError && error.code === 'UPSTREAM_COOLDOWN');
        assert.equal(fetches, 1, 'no request while resting');
        assert.deepEqual(sleeps, []);

        await pg.exec(`UPDATE social.upstream_cooldowns SET blocked_until = now() - interval '1 minute'`);
        await collector.profile('demo');
        for (let i = 0; i < 3; i++) await collector.posts('demo', '0');
        assert.deepEqual(sleeps, [4, 8, 6]);
        assert.equal((await pg.query('SELECT strikes FROM social.upstream_cooldowns')).rows[0].strikes, 0);
    } finally { await pg.close(); }
});

test('a manual refresh lists clips at most every 6 hours and otherwise updates only the profile', async () => {
    const { pg, database } = await createDatabase();
    try {
        let listings = 0;
        const collector = new TikTokPublicCollector(async () => ({ status: 200, text: embed }), async () => { listings++; return { code: 0, stdout: listing, stderr: '' }; });
        const waits: number[] = [];
        const config = tiktokPublicConfig(readSyncConfig({}), {});
        const service = new SyncService(new SyncStore(database, 'tiktok'), collector, config, async ms => { waits.push(ms); }, () => 0.5);
        const first = await service.run('demo', 'manual', 'latest');
        assert.deepEqual([first.run?.status, first.run?.pages_processed, listings], ['succeeded', 1, 1]);
        assert.deepEqual(waits, [6500], '3 s plus a random part of up to 7 s between the profile page and the listing');

        const second = await service.run('demo', 'manual', 'latest');
        assert.deepEqual([second.run?.status, second.run?.profile_saved, second.run?.pages_processed, listings], ['succeeded', true, 0, 1]);
        await pg.exec(`UPDATE social.sync_runs SET finished_at = finished_at - interval '7 hours'`);
        const later = await service.run('demo', 'manual', 'latest');
        assert.deepEqual([later.run?.pages_processed, listings], [1, 2]);

        // Scheduled runs are never cut short by the manual limit.
        const scheduled = await service.run('demo', 'scheduler', 'rotating');
        assert.deepEqual([scheduled.run?.pages_processed, listings], [1, 3]);
    } finally { await pg.close(); }
});

test('the daily run starts after a random wait of up to SYNC_START_JITTER_MINUTES', async () => {
    const waits: number[] = [];
    const config = { ...tiktokPublicConfig(readSyncConfig({}), {}), schedulerMode: 'internal' as const };
    assert.equal(config.startJitterMinutes, 60);
    assert.equal(tiktokPublicConfig(readSyncConfig({ SYNC_START_JITTER_MINUTES: '0' }), { SYNC_START_JITTER_MINUTES: '0' }).startJitterMinutes, 0);
    const emptyQuery = (async () => ({ rows: [] })) as unknown as Parameters<typeof startCronJobs>[1];
    const task = startCronJobs({ config }, emptyQuery, () => 0.5, async ms => { waits.push(ms); })!;
    try {
        await task.execute();
        assert.deepEqual(waits, [30 * 60000]);
    } finally { await task.destroy(); }
});
