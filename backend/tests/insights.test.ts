import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { createSocialRouter } from '../src/routes/social';
import type { CalendarPost } from '../src/services/calendarModel';
import { buildInsights, neighbourRatio, rankZ, rateClips, spread, type RatedClip } from '../src/services/insightsModel';
import { progress, viewsAt, type Curve } from '../src/services/earlyModel';
import { createDatabase } from './helpers/legacyFixture';

const DAY = 86_400_000, END = Date.parse('2026-12-15T16:59:59Z');
const post = (id: string, published: number, views: number | null, extra: Partial<CalendarPost> = {}): CalendarPost => ({
    account_id: 'a', platform: 'tiktok', handle: 'tt', post_id: id, format: 'video', caption: null, url: null, cover_url: null, cover_stored: false,
    duration_sec: 60, published_at: new Date(published), views, likes: null, comments: null, shares: null, saves: null, engagement_rate: null, measured_at: null, ...extra,
});
const clip = (id: string, ratio: number, extra: Partial<RatedClip> = {}): RatedClip =>
    ({ id, ratio, ratios: {}, posts: [], published: new Date('2026-12-07T05:00:00Z'), duration: 45, tags: [], ...extra });

test('a post is measured against settled posts of its account around the same time', () => {
    const target = post('t', END - 30 * DAY, 500);
    const near = Array.from({ length: 10 }, (_, i) => post(`n${i}`, END - (25 + i) * DAY, i < 5 ? 100 : 300));
    const ignored = [post('far', END - 100 * DAY, 9e6), post('fresh', END + DAY, 9e6), post('other', END - 30 * DAY, 9e6, { account_id: 'b' }), post('none', END - 30 * DAY, null)];
    assert.equal(neighbourRatio(target, [target, ...near, ...ignored], END), 2.5);
    assert.equal(neighbourRatio(target, [target, ...near.slice(1)], END), null, 'nine posts are too few');
    assert.equal(neighbourRatio(post('new', END + 1, 500), near, END), null, 'a fresh clip is not judged');
});

test('a clip counts once, on the chosen platforms, with length and tags from any of them', () => {
    const near = Array.from({ length: 10 }, (_, i) => post(`n${i}`, END - (25 + i) * DAY, 100));
    const fb = near.map(p => ({ ...p, account_id: 'f', platform: 'facebook' as const }));
    const group = [post('t', END - 30 * DAY, 100, { caption: 'x #Series' }), post('f', END - 30 * DAY, 300, { account_id: 'f', platform: 'facebook', duration_sec: null })];
    const all = [...near, ...fb, ...group];
    const rate = (platforms: CalendarPost['platform'][]) => rateClips([group], all, platforms, END - 60 * DAY, END);
    assert.equal(rate(['tiktok', 'facebook'])[0].ratio, 2);
    const [only] = rate(['facebook']);
    assert.deepEqual([only.ratio, only.duration, only.tags, only.posts.length], [3, 60, ['#series'], 1]);
    assert.deepEqual(rate(['youtube']), []);
});

test('one viral clip does not make a group look good, and small groups are not judged', () => {
    const usual = Array.from({ length: 40 }, (_, i) => clip(`u${i}`, 0.8 + (i % 5) / 10));
    const viral = Array.from({ length: 12 }, (_, i) => clip(`v${i}`, i === 0 ? 90 : 0.8 + (i % 5) / 10, { duration: 100 }));
    const few = Array.from({ length: 9 }, (_, i) => clip(`f${i}`, 9, { duration: 150 }));
    const { groups, takeaways } = buildInsights([...usual, ...viral, ...few]);
    const [, , mid, long] = groups.length;
    assert.equal(mid.signal, null);
    assert.deepEqual([long.clips, long.enough, long.signal], [9, false, null]);
    assert.deepEqual(takeaways, []);
    assert.deepEqual(groups.length.at(-1), { key: '180-up', also: [], clips: 0, ratio: null, rest: 1, enough: false, signal: null, z: 0, doubled: null, top: [] });
});

test('clear differences become takeaways; tags on the same clips are one series and the channel tag is none', () => {
    const plain = Array.from({ length: 40 }, (_, i) => clip(`p${i}`, 0.5 + i / 100, { tags: ['#channel'] }));
    const good = Array.from({ length: 20 }, (_, i) => clip(`g${i}`, 2 + i / 100, { tags: ['#channel', '#show', ...(i ? ['#showtwo'] : [])], duration: 130, published: new Date('2026-12-06T18:30:00Z') }));
    const { groups, takeaways, listed } = buildInsights([...plain, ...good]);
    assert.deepEqual(groups.series.map(g => [g.key, g.also, g.clips, g.signal, g.doubled]), [['#show', ['#showtwo'], 20, 'strong', 100]]);
    assert.deepEqual(groups.series[0].top, ['g19', 'g18', 'g17', 'g16', 'g15']);
    assert.ok(listed.some(c => c.id === 'g19'));
    assert.equal(groups.weekday[0].clips, 60, '01:30 on Monday in Bangkok is still Sunday in UTC');
    assert.equal(groups.hour[0].clips, 20);
    assert.equal(takeaways.length, 3);
    assert.ok(rankZ([3, 4], [1, 2]) > 0 && rankZ([1, 2], [3, 4]) < 0 && rankZ([1, 2], [1, 2]) === 0);
});

test('views at an age come from the snapshots around it, never from guesses', () => {
    const curve: Curve = [{ hours: 10, views: 100 }, { hours: 34, views: 340 }, { hours: 130, views: 1000 }];
    assert.equal(viewsAt(curve, 22), 220);
    assert.equal(viewsAt(curve, 34), 340);
    assert.deepEqual([viewsAt(curve, 5), viewsAt(curve, 200), viewsAt(curve, 60)], [null, null, null], 'before the first, after the last, across missing days');
});

test('a fresh clip is compared at its own age and forecast only from two days old', () => {
    // Every earlier clip doubles between day 3 and day 14; sizes run from 100 to 2000.
    const line = (scale: number): Curve => Array.from({ length: 15 }, (_, day) => ({ hours: day * 24, views: scale * (day <= 3 ? day / 3 : 1 + (day - 3) / 11) }));
    const earlier = Array.from({ length: 20 }, (_, i) => line((i + 1) * 100));
    const now = progress({ hours: 72, views: 2100 }, earlier);
    assert.equal(now.ratio, 2);
    assert.deepEqual(Object.values(now.forecast!).map(Math.round), [4200, 4200, 4200]);
    assert.equal(progress({ hours: 30, views: 500 }, earlier).forecast, null);
    assert.equal(progress({ hours: 10, views: 500 }, earlier).ratio, null, 'the first day is not judged');
    assert.deepEqual(progress({ hours: 72, views: 2100 }, earlier.slice(1)), { ratio: null, forecast: null, references: 19 });
});

test('clips that did well on one platform only are told apart from those that did well everywhere', () => {
    const result = spread([
        clip('all', 3, { ratios: { tiktok: 3, youtube: 2 } }), clip('two', 3, { ratios: { tiktok: 3, youtube: 2, instagram: 1 } }),
        clip('gap', 3, { ratios: { tiktok: 0.5, youtube: 5 } }), clip('near', 3, { ratios: { tiktok: 2, youtube: 1.9 } }),
        clip('none', 1, { ratios: { tiktok: 1, youtube: 1 } }), clip('single', 9, { ratios: { tiktok: 9 } }),
    ]);
    assert.deepEqual({ ...result, lopsided: result.lopsided.map(c => c.id) },
        { compared: 5, everywhere: 1, some: 1, alone: 2, aloneOn: { youtube: 1, tiktok: 1 }, lopsided: ['gap', 'near'] });
});

test('the insights route covers a year of settled clips and rejects unknown platforms', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(`INSERT INTO social.accounts(id,platform,handle,is_active) VALUES (60,'tiktok','tt',true),(61,'youtube','yt',true),(63,'facebook','fb',false);
        INSERT INTO social.posts(id,account_id,platform_post_id,caption,duration_sec,published_at,last_seen_at)
            SELECT 700+i,60,'t'||i,'clip '||i,45,'2026-12-15T05:00:00Z'::timestamptz - make_interval(days => i),now() FROM generate_series(0,11) i;
        INSERT INTO social.posts(id,account_id,platform_post_id,caption,duration_sec,published_at,last_seen_at) VALUES
            (750,60,'fresh','fresh',45,'2026-12-20T05:00:00Z',now()),(751,63,'off','off',45,'2026-12-10T05:00:00Z',now());
        INSERT INTO social.post_snapshots(post_id,date,fetched_at,views) SELECT id,'2026-12-22',now(),CASE id WHEN 700 THEN 300 ELSE 100 END FROM social.posts WHERE id>=700;`);
    const app = express().use('/social', createSocialRouter(query, { now: () => new Date('2026-12-22T05:00:00Z') }));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/social/insights`;
    try {
        const { data } = await (await fetch(base)).json();
        assert.deepEqual([data.from, data.to, data.clips, data.available], ['2025-12-16', '2026-12-15', 12, ['tiktok', 'youtube']]);
        assert.deepEqual([data.groups.length[0].clips, data.groups.length[0].ratio, data.groups.length[0].top[0]], [12, 1, 'tiktok-t0']);
        const best = data.listed.find((c: { id: string }) => c.id === 'tiktok-t0');
        assert.deepEqual([best.ratio, best.views, best.links], [3, '300', [{ platform: 'tiktok', url: 'https://www.tiktok.com/@tt/video/t0' }]]);
        assert.deepEqual(data.recent.map((c: { id: string; posts: { comparable: boolean; ratio: number | null }[] }) => [c.id, c.posts[0].ratio, c.posts[0].comparable]).slice(0, 2),
            [['tiktok-fresh', null, false], ['tiktok-t0', null, false]], 'newest first; one reading each is too little to compare');
        assert.deepEqual(data.spread, { compared: 0, everywhere: 0, some: 0, alone: 0, aloneOn: {}, clips: [] });
        assert.equal((await (await fetch(`${base}?platforms=youtube`)).json()).data.clips, 0);
        for (const bad of ['platforms=', 'platforms=tiktok,x']) assert.equal((await fetch(`${base}?${bad}`)).status, 400);
    } finally { server.close(); await pg.close(); }
});
