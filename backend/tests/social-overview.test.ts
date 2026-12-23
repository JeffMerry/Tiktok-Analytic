import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { createSocialRouter, nextDailyRun } from '../src/routes/social';
import { createDatabase } from './helpers/legacyFixture';

// 12:00 in Bangkok on 2026-12-22.
const NOW = new Date('2026-12-22T05:00:00Z');

async function serve(query: Parameters<typeof createSocialRouter>[0]) {
    const app = express().use('/social', createSocialRouter(query, { now: () => NOW }));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}/social` };
}

const seed = `
    INSERT INTO social.accounts(id,platform,handle,display_name,is_active) VALUES
        (60,'tiktok','tt','TT',true),(61,'instagram','ig','IG',true),(62,'youtube','yt','YT',true),(63,'facebook','fb','FB',false);
    INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers,posts_count) VALUES
        (60,'2026-12-10','2026-12-10T05:00:00Z',900,10),(60,'2026-12-15','2026-12-15T05:00:00Z',1000,11),(60,'2026-12-22','2026-12-22T04:00:00Z',1100,13),
        (61,'2026-12-22','2026-12-22T04:00:00Z',50,4),
        (62,'2026-11-01','2026-11-01T05:00:00Z',7,1),(62,'2026-12-20','2026-12-20T05:00:00Z',300,9),(62,'2026-12-22','2026-12-22T04:00:00Z',320,9);
    INSERT INTO social.posts(id,account_id,platform_post_id,format,caption,published_at,last_seen_at) VALUES
        (600,60,'t1','video','rated','2026-12-20T03:00:00Z','2026-12-22T04:00:00Z'),
        (601,60,'t2','video','no shares','2026-12-21T03:00:00Z','2026-12-22T04:00:00Z'),
        (602,60,'t3','video','old','2026-12-01T03:00:00Z','2026-12-22T04:00:00Z'),
        (603,60,'t4','video','previous week','2026-12-12T03:00:00Z','2026-12-22T04:00:00Z'),
        (610,61,'i1','reel','reel','2026-12-19T03:00:00Z','2026-12-22T04:00:00Z'),
        (611,61,'i2','post','image','2026-12-18T03:00:00Z','2026-12-22T04:00:00Z'),
        (620,62,'y1','video','clip','2026-12-21T03:00:00Z','2026-12-22T04:00:00Z');
    INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes,comments,shares,saves) VALUES
        (600,'2026-12-21','2026-12-21T04:00:00Z',10,1,1,1,0),
        (600,'2026-12-22','2026-12-22T04:00:00Z',1000,80,10,10,3),
        (601,'2026-12-22','2026-12-22T04:00:00Z',500,40,5,NULL,NULL),
        (602,'2026-12-22','2026-12-22T04:00:00Z',99999,1,1,1,1),
        (603,'2026-12-15','2026-12-15T04:00:00Z',100,10,1,0,0),
        (603,'2026-12-22','2026-12-22T04:00:00Z',300,30,3,0,0),
        (610,'2026-12-22','2026-12-22T04:00:00Z',200,15,5,NULL,NULL),
        (611,'2026-12-22','2026-12-22T04:00:00Z',NULL,30,2,NULL,NULL),
        (620,'2026-12-22','2026-12-22T04:00:00Z',400,20,4,NULL,NULL);`;

test('the overview compares every active account and rates engagement per platform', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(seed);
    const { server, base } = await serve(query);
    try {
        const body = await (await fetch(base + '/overview?days=7')).json();
        assert.equal(body.data.today, '2026-12-22');
        const accounts = body.data.accounts;
        assert.deepEqual(accounts.map((a: { account: { platform: string } }) => a.account.platform), ['tiktok', 'youtube', 'instagram'],
            'inactive accounts are left out; platforms keep a fixed order');

        const [tiktok, youtube, instagram] = accounts;
        assert.equal(tiktok.windowStart, '2026-12-16');
        assert.equal(tiktok.followersBaselineDate, '2026-12-15');
        assert.equal(tiktok.followersChange, '100');
        assert.deepEqual(tiktok.history.map((row: { date: string }) => row.date), ['2026-12-22']);
        // t3 was published before the window; t2 has no share count, so only t1 is rated: (80+10+10)/1000.
        assert.equal(tiktok.posts.published, 2);
        assert.equal(tiktok.posts.views, '1500');
        assert.equal(tiktok.posts.rated, 1);
        assert.equal(tiktok.posts.engagement_rate, '10.00');
        assert.deepEqual(tiktok.topPosts.map((p: { post_id: string; engagement_rate: string | null }) => [p.post_id, p.engagement_rate]),
            [['t1', '10.00'], ['t2', null]]);
        assert.deepEqual(tiktok.daily.map((d: { date: string; views: string; published: number }) => [d.date, d.published, d.views]),
            [['2026-12-20', 1, '1000'], ['2026-12-21', 1, '500']], 'daily rows group posts by their Bangkok publish date');
        // The 7 days before the window (Dec 9–15) hold t4: (30+3+0)/300 with its parts for combining accounts.
        assert.equal(tiktok.previous.published, 1);
        assert.equal(tiktok.previous.views, '300');
        assert.equal(tiktok.previous.rated_interactions, '33');
        assert.equal(tiktok.previous.rated_views, '300');
        assert.equal(tiktok.posts.rated_interactions, '100');

        // Views gained in the window, counted on the day they were measured:
        // Dec 21 t1's first snapshot (published in the window): 10.
        // Dec 22 t1 +990, t2's first snapshot 500, t4 +200 since its Dec 15 snapshot (the day before the window);
        // t3 was published before the window and has no earlier snapshot, so its gain is unknown.
        assert.deepEqual(tiktok.viewGains.daily.map((d: { date: string; views: string; measured: number; unmeasured: number }) =>
            [d.date, d.views, d.measured, d.unmeasured]), [['2026-12-21', '10', 1, 0], ['2026-12-22', '1690', 3, 1]]);
        assert.equal(tiktok.viewGains.views, '1700');
        assert.equal(tiktok.viewGains.measuredDays, 2);
        assert.deepEqual(tiktok.topGainers.map((p: { post_id: string; views_gained: string }) => [p.post_id, p.views_gained]),
            [['t1', '1000'], ['t2', '500'], ['t4', '200']], 'old posts count too; t3 has no measurable gain');
        // Median of the latest views of t1 (1000) and t2 (500).
        assert.equal(tiktok.posts.median_views, '750');
        // Dec 9–15: t4 published Dec 12 and first measured Dec 15.
        assert.equal(tiktok.previousViewGains, '100');
        assert.equal(tiktok.previousFollowersChange, '100');
        // One snapshot of a post published before the window measures nothing.
        assert.equal(instagram.viewGains.views, '200');

        // Instagram reports no shares, so (15+5)/200; the image post has no views and is not rated.
        assert.equal(instagram.countsShares, false);
        assert.equal(instagram.posts.published, 2);
        assert.equal(instagram.posts.measured, 1);
        assert.equal(instagram.posts.engagement_rate, '10.00');
        assert.equal(instagram.followersChange, null, 'one snapshot has nothing to compare with');

        assert.equal(youtube.followersChange, '20');
        assert.equal(youtube.posts.engagement_rate, '6.00');
        assert.equal(youtube.previous.published, 0, 'twice 7 days still fits inside YouTube retention');

        // 90 days asked, but YouTube keeps 29: its window and baseline stay inside retention.
        const long = await (await fetch(base + '/overview?days=90')).json();
        const yt = long.data.accounts.find((a: { account: { platform: string } }) => a.account.platform === 'youtube');
        assert.equal(yt.windowStart, '2026-11-24');
        assert.equal(yt.retentionDays, 29);
        assert.equal(yt.followersBaselineDate, '2026-12-20');
        assert.equal(yt.previous, null, 'the period before 29 days is past YouTube retention');
        const tt = long.data.accounts.find((a: { account: { platform: string } }) => a.account.platform === 'tiktok');
        assert.equal(tt.followersChange, '200');
        assert.equal(tt.posts.published, 4);

        assert.equal((await fetch(base + '/overview?days=14')).status, 400);

        // A chosen range of dates, both ends included.
        const range = (await (await fetch(base + '/overview?from=2026-12-10&to=2026-12-15')).json()).data;
        assert.deepEqual([range.from, range.to, range.days], ['2026-12-10', '2026-12-15', 6]);
        const rt = range.accounts.find((a: { account: { platform: string } }) => a.account.platform === 'tiktok');
        assert.equal(rt.windowStart, '2026-12-10');
        assert.equal(rt.posts.published, 1, 'only t4 was published in the range');
        assert.equal(rt.followersChange, '100');
        assert.equal(rt.followersBaselineDate, '2026-12-10');
        assert.equal(rt.viewGains.views, '100', 't4 was published in the range: its first snapshot counts whole');
        assert.equal(rt.previous.published, 0);
        assert.deepEqual(rt.history.map((row: { date: string }) => row.date), ['2026-12-10', '2026-12-15'], 'history stops at the end of the range');
        assert.equal(Number(rt.latest.followers), 1100, 'the profile still shows the latest numbers');

        // A range wholly older than YouTube retention finds nothing for YouTube.
        const old = (await (await fetch(base + '/overview?from=2026-11-01&to=2026-11-10')).json()).data;
        const oy = old.accounts.find((a: { account: { platform: string } }) => a.account.platform === 'youtube');
        assert.equal(oy.posts.published, 0);
        assert.equal(oy.followersChange, null);
        assert.equal(oy.previous, null);
        assert.equal(oy.viewGains.views, null);

        for (const bad of ['from=2026-12-15&to=2026-12-10', 'from=2026-12-01&to=2026-12-23', 'from=2026-02-30&to=2026-03-01', 'from=2026-12-01', 'from=2024-01-01&to=2026-12-01'])
            assert.equal((await fetch(base + '/overview?' + bad)).status, 400, bad);
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        await pg.close();
    }
});

test('the post list carries an engagement rate and can sort by it', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(seed);
    const { server, base } = await serve(query);
    try {
        const page = await (await fetch(base + '/tiktok/tt/posts?sortBy=engagement&order=DESC')).json();
        assert.deepEqual(page.data.map((p: { post_id: string; engagement_rate: string | null }) => [p.post_id, p.engagement_rate]),
            [['t4', '11.00'], ['t1', '10.00'], ['t3', '0.00'], ['t2', null]]);
        const ig = await (await fetch(base + '/instagram/ig/posts')).json();
        assert.deepEqual(ig.data.map((p: { post_id: string; engagement_rate: string | null }) => [p.post_id, p.engagement_rate]),
            [['i1', '10.00'], ['i2', null]]);
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        await pg.close();
    }
});

test('the collection status says when each active account was last collected', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(seed + `
        INSERT INTO social.sync_runs(id,account_id,source,mode,status,report_date,started_at,finished_at) VALUES
            ('00000000-0000-0000-0000-000000000001',60,'scheduler','rotating','succeeded','2026-12-21','2026-12-21T17:05:00Z','2026-12-21T17:06:00Z'),
            ('00000000-0000-0000-0000-000000000002',60,'manual','latest','running','2026-12-22','2026-12-22T04:30:00Z',NULL),
            ('00000000-0000-0000-0000-000000000003',61,'scheduler','rotating','failed','2026-12-21','2026-12-21T17:05:00Z','2026-12-21T17:05:30Z'),
            ('00000000-0000-0000-0000-000000000004',62,'scheduler','rotating','running','2026-12-21','2026-12-21T17:05:00Z',NULL);`);
    const { server, base } = await serve(query);
    try {
        const body = await (await fetch(base + '/collection')).json();
        assert.deepEqual(body.data.accounts.map((a: { platform: string; latest_status: string | null; running: boolean; last_success_at: string | null }) =>
            [a.platform, a.latest_status, a.running, a.last_success_at && new Date(a.last_success_at).toISOString()]), [
            ['tiktok', 'running', true, '2026-12-21T17:06:00.000Z'],
            ['youtube', 'running', false, null],
            ['instagram', 'failed', false, null],
        ], 'a run older than two hours is not running; inactive accounts are left out');
        assert.equal(body.data.nextRunAt, nextDailyRun(NOW), 'the next run follows the schedule settings of this process');
    } finally { server.close(); await pg.close(); }
});

test('the next daily run follows a plain daily Bangkok schedule', () => {
    assert.equal(nextDailyRun(new Date('2026-12-22T16:00:00Z'), { SYNC_CRON_SCHEDULE: '5 0 * * *' }), '2026-12-22T17:05:00.000Z');
    assert.equal(nextDailyRun(new Date('2026-12-22T17:05:00Z'), { SYNC_CRON_SCHEDULE: '5 0 * * *' }), '2026-12-23T17:05:00.000Z');
    assert.equal(nextDailyRun(new Date('2026-12-22T05:00:00Z'), { SYNC_CRON_SCHEDULE: '*/30 * * * *' }), null);
    assert.equal(nextDailyRun(new Date('2026-12-22T05:00:00Z'), { SYNC_SCHEDULER_MODE: 'off' }), null);
});
