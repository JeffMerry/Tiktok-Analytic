import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { createSocialRouter } from '../src/routes/social';
import { dailyGains } from '../src/services/dailyModel';
import { searchKey } from '../src/services/libraryModel';
import { createDatabase } from './helpers/legacyFixture';

test('search treats the common Thai spellings of one word as the same', () => {
    assert.equal(searchKey('เเกล้งป๊า #ABC'), searchKey('แกล้งป๊า #abc'));
    assert.equal(searchKey('ท\u0e4d\u0e32'), 'ทำ');
});

const read = (at: string, views: number) => ({ at: new Date(at), views });

test('daily views come from the counter at each Bangkok midnight', () => {
    const { fromStart, days } = dailyGains(new Date('2026-12-01T05:00:00Z'), [
        // Midnight in Bangkok is 17:00 UTC. The last reading leaves 5 December unfinished.
        read('2026-12-01T17:00:00Z', 100), read('2026-12-03T05:00:00Z', 460), read('2026-12-03T17:00:00Z', 500), read('2026-12-04T20:00:00Z', 770),
    ]);
    assert.equal(fromStart, true);
    assert.deepEqual(days.map(day => [day.date, day.views, day.estimated]), [['2026-12-01', 100, false], ['2026-12-02', 240, false], ['2026-12-03', 160, false], ['2026-12-04', 240, false]]);
});

test('gaps, corrections and late first readings are not turned into daily figures', () => {
    const late = dailyGains(new Date('2026-06-01T05:00:00Z'), [read('2026-12-01T17:00:00Z', 1000), read('2026-12-02T17:00:00Z', 1010)]);
    assert.deepEqual(late, { fromStart: false, days: [{ date: '2026-12-02', views: 10, estimated: false }] });
    const { days } = dailyGains(new Date('2026-12-01T00:00:00Z'), [
        read('2026-12-01T17:00:00Z', 100), read('2026-12-03T17:00:00Z', 300), read('2026-12-04T17:00:00Z', 250), read('2026-12-05T17:00:00Z', 260),
        read('2026-12-10T17:00:00Z', 900), read('2026-12-11T17:00:00Z', 950), read('2026-12-19T17:00:00Z', 2000)]);
    assert.deepEqual(days.map(day => day.views), [100, 100, 100, null, 10, null, null, null, null, null, 50]);
    assert.deepEqual(days.filter(day => day.estimated).map(day => day.date), ['2026-12-02', '2026-12-03']);
    assert.deepEqual(dailyGains(new Date('2026-06-01T05:00:00Z'), [read('2026-12-01T17:00:00Z', 1000)]).days, []);
});

test('the clip library lists each clip once and filters, sorts and pages it', async () => {
    const { pg, query } = await createDatabase();
    // Clip 1 is on both platforms and only YouTube has a lasting cover; clip 2 is TikTok only; clip 3 has no views yet.
    await pg.exec(`INSERT INTO social.accounts(id,platform,handle,is_active) VALUES (60,'tiktok','tt',true),(61,'youtube','yt',true),(63,'facebook','fb',false);
        INSERT INTO social.posts(id,account_id,platform_post_id,caption,duration_sec,published_at,thumbnail_url,last_seen_at) VALUES
            (701,60,'a','แกล้งป๊า กินเผ็ด #Show',60,'2026-11-30T17:30:00Z','https://tt/a',now()),(702,61,'b','แกล้งป๊า กินเผ็ด',60,'2026-11-30T17:35:00Z','https://yt/b',now()),
            (703,60,'c','ทำขนมปัง',45,'2026-11-20T05:00:00Z','https://tt/c',now()),(704,60,'d','ใหม่มาก',30,'2026-12-21T05:00:00Z',NULL,now()),
            (705,63,'off','ปิดแล้ว',45,'2026-12-10T05:00:00Z',NULL,now());
        INSERT INTO social.posts(id,account_id,platform_post_id,caption,duration_sec,published_at,last_seen_at)
            SELECT 800+i,60,'n'||i,'old '||i,20+i*5,'2025-11-01T05:00:00Z'::timestamptz + make_interval(days => i),now() FROM generate_series(0,29) i;
        INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes) VALUES (701,'2026-12-22',now(),400,10),(702,'2026-12-22',now(),500,NULL),(703,'2026-12-22',now(),600,5);
        INSERT INTO social.post_snapshots(post_id,date,fetched_at,views) SELECT 800+i,'2026-12-22',now(),CASE i WHEN 5 THEN 300 ELSE 100 END FROM generate_series(0,29) i;`);
    const app = express().use('/social', createSocialRouter(query, { now: () => new Date('2026-12-22T05:00:00Z') }));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = (path: string) => `http://127.0.0.1:${(server.address() as { port: number }).port}/social/clips${path}`;
    const get = (params = '') => fetch(base(`?${params}`));
    const load = async (params = '') => (await (await get(params)).json()).data;
    const ids = async (params: string) => (await load(params)).clips.map((clip: { id: string }) => clip.id);
    try {
        const all = await load();
        assert.deepEqual([all.total, all.pages, all.clips.length, all.years, all.available], [33, 2, 24, [2026, 2025], ['tiktok', 'youtube']]);
        const [first] = all.clips;
        assert.deepEqual([first.id, first.views, first.likes, first.shares, first.covers], ['tiktok-a', '900', '10', null, ['https://yt/b', 'https://tt/a']]);
        assert.deepEqual(first.posts.map((post: { platform: string; views: number }) => [post.platform, Number(post.views)]), [['tiktok', 400], ['youtube', 500]]);
        const second = await load('page=2');
        assert.equal(new Set([...all.clips, ...second.clips].map(clip => clip.id)).size, 33, 'pages neither repeat nor skip a clip');
        assert.equal(second.clips.at(-1).id, 'tiktok-d', 'a clip with no views yet comes last');
        assert.equal(second.clips.at(-1).views, null);

        assert.deepEqual((await ids('platforms=tiktok')).slice(0, 2), ['tiktok-c', 'tiktok-a']);
        assert.deepEqual((await load('platforms=tiktok')).clips[1].covers[0], 'https://yt/b', 'the other platform still lends its cover');
        assert.deepEqual(await ids('platforms=youtube'), ['tiktok-a']);
        assert.deepEqual((await ids('sort=latest')).slice(0, 3), ['tiktok-d', 'tiktok-a', 'tiktok-c']);
        const best = (await load('sort=ratio')).clips;
        assert.deepEqual([best[0].id, best[0].ratio], ['tiktok-n5', 3]);
        assert.deepEqual(await ids(`search=${encodeURIComponent('เเกล้ง #show')}`), ['tiktok-a']);
        assert.deepEqual(await ids(`search=${encodeURIComponent('แกล้ง ขนมปัง')}`), [], 'every word must match');
        assert.deepEqual(await ids('from=2026-12-01&to=2026-12-01'), ['tiktok-a'], '00:30 in Bangkok belongs to the new day');
        await pg.exec(`INSERT INTO social.post_snapshots(post_id,date,fetched_at,views) VALUES (701,'2026-12-01','2026-12-01T17:00:00Z',300),(701,'2026-12-02','2026-12-02T17:00:00Z',350);`);
        for (const id of ['tiktok-a', 'youtube-b']) {
            const clip = (await (await fetch(base(`/${id}`))).json()).data;
            assert.deepEqual([clip.id, clip.views, clip.posts.map((post: { platform: string }) => post.platform)], ['tiktok-a', '900', ['tiktok', 'youtube']]);
            assert.deepEqual([clip.posts[0].fromStart, clip.posts[0].days.slice(0, 2).map((d: { date: string; views: number }) => [d.date, d.views])], [true, [['2026-12-01', 300], ['2026-12-02', 50]]]);
        }
        assert.equal((await fetch(base('/tiktok-none'))).status, 404);
        for (const bad of ['platforms=', 'platforms=x', 'sort=x', 'page=0', 'page=1.5', 'from=2026-02-30', 'from=2026-12-02&to=2026-12-01']) assert.equal((await get(bad)).status, 400, bad);
    } finally { server.close(); await pg.close(); }
});
