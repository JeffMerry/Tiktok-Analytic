import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, seedLegacy } from './helpers/legacyFixture';

const counts = `SELECT (SELECT COUNT(*) FROM social.accounts)::int AS accounts, (SELECT COUNT(*) FROM social.posts)::int AS posts,
    (SELECT COUNT(*) FROM social.account_snapshots)::int AS account_snapshots, (SELECT COUNT(*) FROM social.post_snapshots)::int AS post_snapshots,
    (SELECT COUNT(*) FROM social.sync_state)::int AS sync_state, (SELECT COUNT(*) FROM social.sync_runs)::int AS sync_runs`;

test('the TikTok import keeps one sample per Bangkok date and can be re-run to pick up late writes', async () => {
    const { pg, query } = await createDatabase();
    try {
        await seedLegacy(query);
        await pg.exec(`INSERT INTO channel_sync_state(username,older_cursor,last_successful_at,last_sweep_completed_at,last_daily_sync_date)
                VALUES('fixture','c9','2026-12-13T13:00:00Z','2026-12-10T13:00:00Z','2026-12-13'),('never-saved',NULL,NULL,NULL,NULL);
            INSERT INTO sync_runs(id,username,source,mode,status,report_date,videos_processed)
                VALUES('00000000-0000-4000-8000-000000000001','fixture','cron','rotating','succeeded','2026-12-13',7);`);
        await pg.exec('SELECT social.import_legacy_tiktok()');
        const first = (await pg.query(counts)).rows[0];
        // 189+37+13+2+1+3+2 sampled Bangkok dates; the handle that never saved a profile still keeps its sync state.
        assert.deepEqual(first, { accounts: 3, posts: 8, account_snapshots: 189, post_snapshots: 247, sync_state: 2, sync_runs: 1 });

        const day = await pg.query(`SELECT views, fetched_at FROM social.post_snapshots WHERE post_id=2 AND date='2026-12-13'`);
        assert.deepEqual(day.rows, [{ views: 80, fetched_at: new Date('2026-12-13T09:00:00Z') }]);
        const state = await pg.query(`SELECT cursor, last_daily_date::text FROM social.sync_state s JOIN social.accounts a ON a.id=s.account_id WHERE a.handle='fixture'`);
        assert.deepEqual(state.rows, [{ cursor: 'c9', last_daily_date: '2026-12-13' }]);
        const run = await pg.query(`SELECT posts_processed FROM social.sync_runs`);
        assert.deepEqual(run.rows, [{ posts_processed: 7 }]);

        // An old process keeps writing during deploy; a second import adds only what is new.
        await pg.exec(`INSERT INTO videos(id,channel_id,video_id,posted_at) VALUES(9,1,'late','2026-12-14T01:00:00Z');
            INSERT INTO video_stats(video_id,views,likes,comments,shares,fetched_at) VALUES(9,5,1,0,0,'2026-12-14T02:00:00Z');`);
        await pg.exec('SELECT social.import_legacy_tiktok()');
        const second = (await pg.query(counts)).rows[0] as typeof first;
        assert.deepEqual(second, { ...first, posts: 9, post_snapshots: 248 });

        // Ids created after the import never collide with the copied ones.
        const created = await pg.query<{ id: number }>(`INSERT INTO social.accounts(platform,handle) VALUES('instagram','new') RETURNING id`);
        assert.ok(created.rows[0].id > 3);
        const post = await pg.query<{ id: number }>(`INSERT INTO social.posts(account_id,platform_post_id) VALUES(1,'fresh') RETURNING id`);
        assert.ok(post.rows[0].id > 9);
    } finally { await pg.close(); }
});

test('the schema stores missing counters as NULL and refuses negative counters', async () => {
    const { pg } = await createDatabase();
    try {
        await pg.exec(`INSERT INTO social.accounts(id,platform,handle) VALUES(100,'facebook','page')`);
        await pg.exec(`INSERT INTO social.account_snapshots(account_id,date,fetched_at) VALUES(100,'2026-12-21',now())`);
        const row = await pg.query(`SELECT followers, likes, views, posts_count FROM social.account_snapshots WHERE account_id=100`);
        assert.deepEqual(row.rows, [{ followers: null, likes: null, views: null, posts_count: null }]);
        await assert.rejects(pg.exec(`INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers) VALUES(100,'2026-12-22',now(),-1)`));
        await assert.rejects(pg.exec(`INSERT INTO social.accounts(platform,handle) VALUES('myspace','x')`));
    } finally { await pg.close(); }
});
