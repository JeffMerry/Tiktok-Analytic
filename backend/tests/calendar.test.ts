import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { createSocialRouter } from '../src/routes/social';
import { captionKey, groupClips, platformViews, typicalRatio, type CalendarPost } from '../src/services/calendarModel';
import { createDatabase } from './helpers/legacyFixture';

const NOW = new Date('2026-12-22T05:00:00Z');
const post = (platform: CalendarPost['platform'], id: string, time: string, caption: string | null, duration: number | null): CalendarPost => ({
    account_id: platform, platform, handle: platform, post_id: id, format: 'video', caption, url: null, cover_url: null, cover_stored: false,
    duration_sec: duration, published_at: new Date(time), views: 1, likes: 1, comments: 1, shares: null, saves: null, engagement_rate: null, measured_at: null,
});
const ids = (posts: CalendarPost[]) => groupClips(posts).map(clip => clip.map(item => item.post_id));

test('captions are compared without tags, mentions, spaces or emoji', () => {
    assert.equal(captionKey('กินวิบากป๊า vs เพื่อน 😩 @ปะป๊า #เจออเดย์'), captionKey('กินวิบากป๊าvsเพื่อน @papa.allday #a'));
    assert.equal(captionKey('#only #tags'), '');
    assert.equal(captionKey(null), '');
});

test('posts of one clip are grouped across platforms', () => {
    assert.deepEqual(ids([
        post('tiktok', 't', '2026-12-04T07:00:00Z', 'ท้ากินเผ็ดสุดในโลก @a', 68), post('instagram', 'i', '2026-12-04T07:04:00Z', 'ท้ากินเผ็ดสุดในโลก @b', 69),
        post('youtube', 'y', '2026-12-04T07:15:00Z', 'ชื่อใหม่บนยูทูบ', 70), post('facebook', 'f', '2026-12-04T07:05:00Z', 'ท้ากินเผ็ดสุดในโลก ปะป๊า', null),
    ]), [['t', 'i', 'f', 'y']]);
});

test('different clips stay apart', () => {
    assert.deepEqual(ids([post('tiktok', 'a', '2026-12-04T07:00:00Z', 'เหมือนกัน', 60), post('youtube', 'b', '2026-12-04T07:10:00Z', 'เหมือนกัน', 600)]),
        [['a'], ['b']], 'a full video is not its short teaser');
    assert.deepEqual(ids([post('tiktok', 'a', '2026-12-01T07:00:00Z', 'เหมือนกัน', 60), post('youtube', 'b', '2026-12-03T07:00:00Z', 'เหมือนกัน', 60)]),
        [['a'], ['b']], 'a repeated caption days later is another clip');
    assert.deepEqual(ids([post('tiktok', 'a', '2026-12-04T07:00:00Z', null, null), post('facebook', 'b', '2026-12-04T07:01:00Z', null, null)]),
        [['a'], ['b']], 'nothing in common is never guessed');
    assert.deepEqual(ids([
        post('tiktok', 'a1', '2026-12-04T03:00:00Z', 'ซ้ำกัน', 60), post('tiktok', 'a2', '2026-12-04T09:00:00Z', 'ซ้ำกัน', 60),
        post('youtube', 'b2', '2026-12-04T09:05:00Z', 'ซ้ำกัน', 60),
    ]), [['a1'], ['a2', 'b2']], 'one post per account, joined to the nearest clip');
});

test('a post is measured against the median of its account in the 90 days before it', () => {
    const at = (platform: CalendarPost['platform'], day: string, views: number | null) => ({ ...post(platform, day, `${day}T05:00:00Z`, null, null), views });
    const earlier = Array.from({ length: 10 }, (_, i) => at('tiktok', `2026-11-${10 + i}`, i < 5 ? 100 : 300));
    const target = at('tiktok', '2026-12-01', 700);
    const others = [at('tiktok', '2026-08-01', 9e6), at('tiktok', '2026-12-05', 9e6), at('youtube', '2026-11-20', 9e6), at('tiktok', '2026-11-25', null)];
    assert.equal(typicalRatio(target, [...earlier, ...others, target]), 3.5, 'older, later, unmeasured and other accounts\' posts do not count');
    assert.equal(typicalRatio(target, earlier.slice(1)), null, 'nine posts are too few');
    assert.equal(typicalRatio({ ...target, views: null }, earlier), null);
    assert.deepEqual(platformViews([at('tiktok', '2026-12-01', 5), at('tiktok', '2026-12-01', null), at('facebook', '2026-12-01', null)]), { tiktok: '5', facebook: null });
});

test('the calendar lists a month of clips by Bangkok date and keeps unknown counters unknown', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(`
        INSERT INTO social.accounts(id,platform,handle,is_active) VALUES
            (60,'tiktok','tt',true),(61,'instagram','ig',true),(62,'youtube','yt',true),(63,'facebook','fb',false);
        INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers) VALUES
            (60,'2026-11-30','2026-11-30T05:00:00Z',100),(60,'2026-12-01','2026-12-01T05:00:00Z',90),(60,'2026-12-05','2026-12-05T05:00:00Z',200);
        INSERT INTO social.posts(id,account_id,platform_post_id,format,caption,url,thumbnail_url,stored_cover_url,duration_sec,published_at,last_seen_at) VALUES
            (600,60,'t1','video','clip one',NULL,'tt-link','tt-copy',60,'2026-11-30T16:58:00Z',now()),
            (610,61,'i1','reel','clip one','ig-url','ig-link',NULL,60,'2026-11-30T17:03:00Z',now()),
            (601,60,'t2','video','clip two',NULL,NULL,NULL,30,'2026-11-30T17:30:00Z',now()),
            (611,61,'i2','post','clip two',NULL,NULL,NULL,NULL,'2026-11-30T17:31:00Z',now()),
            (620,62,'y1','video','expired',NULL,NULL,NULL,30,'2026-12-02T03:00:00Z','2026-10-01T00:00:00Z'),
            (630,63,'f1','reel','inactive',NULL,NULL,NULL,NULL,'2026-12-03T03:00:00Z',now()),
            (602,60,'t3','video','next year',NULL,NULL,NULL,30,'2026-12-31T17:30:00Z',now());
        INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes,comments,shares) VALUES
            (601,'2026-12-01','2026-12-01T05:00:00Z',10,1,0,0),(601,'2026-12-02','2026-12-02T05:00:00Z',1000,80,10,10),
            (611,'2026-12-02','2026-12-02T05:00:00Z',NULL,30,2,NULL);`);
    const app = express().use('/social', createSocialRouter(query, { now: () => NOW }));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/social/calendar`;
    try {
        const { data } = await (await fetch(base)).json();
        assert.deepEqual([data.year, data.month, data.today], [2026, 12, '2026-12-22'], 'defaults to the current Bangkok month');
        assert.deepEqual(data.accounts.map((a: { platform: string }) => a.platform), ['tiktok', 'youtube', 'instagram']);
        assert.equal(data.clips.length, 1, 'clip one began on 30 November; expired, inactive and next-year posts are left out');
        const [clip] = data.clips;
        assert.equal(clip.date, '2026-12-01');
        assert.deepEqual(clip.posts.map((p: { platform: string; views: string | null; engagement_rate: string | null }) => [p.platform, p.views === null ? null : String(p.views), p.engagement_rate]),
            [['tiktok', '1000', '10.00'], ['instagram', null, null]]);
        assert.equal(clip.posts[0].url, 'https://www.tiktok.com/@tt/video/t2');
        assert.deepEqual(data.yearClips,
            [{ date: '2026-11-30', views: { tiktok: null, instagram: null } }, { date: '2026-12-01', views: { tiktok: '1000', instagram: null } }]);
        assert.deepEqual(data.previousClips.map((c: { date: string }) => c.date), ['2026-11-30']);
        assert.equal(clip.posts[0].typical_ratio, null, 'one earlier post is too few to compare with');
        assert.deepEqual(data.followers.map((f: { date: string; change: string }) => [f.date, f.change]), [['2026-12-01', '-10']],
            'a day without a snapshot the day before has no change');

        const november = await (await fetch(`${base}?year=2026&month=11`)).json();
        assert.deepEqual(november.data.clips.map((c: { posts: unknown[]; covers: string[] }) => [c.posts.length, c.covers]), [[2, ['tt-copy', 'ig-link']]],
            'a clip that crosses midnight is dated by its first post');
        const january = await (await fetch(`${base}?year=2027&month=1`)).json();
        assert.deepEqual([january.data.clips.length, january.data.yearClips.length, january.data.previousClips.map((c: { date: string }) => c.date)],
            [1, 1, ['2026-12-01']], 'January is compared with December of the year before');
        for (const bad of ['year=1999', 'month=13', 'month=1.5', 'year=x']) assert.equal((await fetch(`${base}?${bad}`)).status, 400);
    } finally { server.close(); await pg.close(); }
});
