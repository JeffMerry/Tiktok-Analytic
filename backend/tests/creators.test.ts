import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import { createSocialRouter } from '../src/routes/social';
import { assignAccount } from '../src/services/creators';
import { normalizeHandle } from '../src/services/syncConfig';
import { createDatabase } from './helpers/legacyFixture';

const NOW = new Date('2026-12-22T05:00:00Z');

// Both channels publish the same clip on the same platforms at the same minute: the case that must never merge.
const seed = `
    INSERT INTO social.creators(id,slug,name) VALUES (1,'son','Son'),(2,'dad','Dad'),(3,'empty','Empty');
    INSERT INTO social.accounts(id,platform,handle,avatar_url,creator_id,is_active) VALUES
        (10,'tiktok','son',NULL,1,true),(11,'youtube','son','https://yt/son.jpg',1,true),
        (20,'tiktok','dad','https://tt/dad.jpg',2,true),(21,'youtube','dad',NULL,2,true),
        (30,'tiktok','unchecked',NULL,NULL,true),(31,'tiktok','stopped',NULL,3,false);
    INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers) SELECT id, d, d::timestamp + interval '4 hours', id * 10
        FROM social.accounts, (VALUES ('2026-12-20'::date),('2026-12-21')) days(d);
    INSERT INTO social.posts(id,account_id,platform_post_id,format,caption,duration_sec,published_at,last_seen_at)
        SELECT id * 10, id, 'p' || id, 'video', 'a shared family clip #x', 30, '2026-12-20T03:00:00Z', '2026-12-22T04:00:00Z' FROM social.accounts;
    INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes,comments,shares)
        SELECT id * 10, '2026-12-22', '2026-12-22T04:00:00Z', id, 1, 1, 1 FROM social.accounts;`;

test('every report covers one channel, the first by default, and never merges two', async () => {
    const { pg, query } = await createDatabase();
    await pg.exec(seed);
    const app = express().use('/social', createSocialRouter(query, { now: () => NOW }));
    const server = await new Promise<Server>(done => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
    const get = async (path: string) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/social${path}`);
        assert.equal(response.status, 200, path);
        return (await response.json()).data;
    };
    try {
        assert.deepEqual(await get('/creators'), [
            { slug: 'son', name: 'Son', avatar_url: 'https://yt/son.jpg' }, { slug: 'dad', name: 'Dad', avatar_url: 'https://tt/dad.jpg' },
        ], 'a channel without active accounts is left out');

        for (const [asked, handle, ids, views] of [['', 'son', ['p10', 'p11'], '21'], ['creator=dad', 'dad', ['p20', 'p21'], '41'], ['creator=gone', 'son', ['p10', 'p11'], '21']] as const) {
            const handles = (rows: { handle: string }[]) => assert.deepEqual(rows.map(row => row.handle), [handle, handle], asked);
            handles((await get(`/collection?${asked}`)).accounts);
            handles((await get(`/overview?days=7&${asked}`)).accounts.map((item: { account: { handle: string } }) => item.account));

            const calendar = await get(`/calendar?year=2026&month=12&${asked}`);
            handles(calendar.accounts);
            assert.deepEqual(calendar.clips.map((clip: { posts: { post_id: string }[] }) => clip.posts.map(post => post.post_id)), [ids]);
            assert.equal(calendar.yearClips.length, 1);
            assert.equal(calendar.followers.length, 2);

            const library = await get(`/clips?${asked}`);
            assert.equal(library.total, 1);
            assert.equal(library.clips[0].views, views);

            const insights = await get(`/insights?${asked}`);
            assert.deepEqual(insights.recent.map((clip: { views: string }) => clip.views), [views]);
            assert.deepEqual(insights.available, ['tiktok', 'youtube']);
        }
        // A shared link opens the clip of either channel, whichever is chosen.
        assert.equal((await get('/clips/youtube-p21')).views, '41');
        assert.equal((await get('/clips/tiktok-p10?creator=dad')).views, '21');
    } finally { server.close(); await pg.close(); }
});

test('assigning an account makes a new channel appear, and only after the account was collected', async () => {
    const { pg, query } = await createDatabase();
    try {
        const input = { slug: 'dad', platform: 'tiktok', handle: '@Dad.TT' };
        await assert.rejects(assignAccount(query, { ...input, name: 'Dad' }), /not collected yet/);
        await pg.exec(`INSERT INTO social.accounts(platform,handle) VALUES ('tiktok','dad.tt'),('youtube','dad-yt');`);
        await assert.rejects(assignAccount(query, input), /give its name/);
        await assignAccount(query, { ...input, name: 'ป๊า' });
        await assignAccount(query, { slug: 'dad', platform: 'youtube', handle: 'dad-yt' });
        assert.deepEqual((await pg.query(`SELECT c.slug, c.name, a.handle FROM social.accounts a JOIN social.creators c ON c.id = a.creator_id ORDER BY a.id`)).rows,
            [{ slug: 'dad', name: 'ป๊า', handle: 'dad.tt' }, { slug: 'dad', name: 'ป๊า', handle: 'dad-yt' }]);
        for (const bad of [{ ...input, slug: 'Bad Slug' }, { ...input, platform: 'x' }]) await assert.rejects(assignAccount(query, bad), /Invalid/);
    } finally { await pg.close(); }
});

test('the migration gives the accounts already tracked to the first channel only', async () => {
    const { pg } = await createDatabase();
    try {
        await pg.exec(`ALTER TABLE social.accounts DROP COLUMN creator_id; DROP TABLE social.creators;
            INSERT INTO social.accounts(platform,handle) VALUES ('tiktok','jjayallday'),('youtube','jjayallday'),('instagram','jjay_allday'),('facebook','61556256427964'),('tiktok','other');`);
        await pg.exec(readFileSync(resolve(__dirname, '../supabase/migrations/20261225000000_creators.sql'), 'utf8'));
        assert.deepEqual((await pg.query(`SELECT a.handle, c.name FROM social.accounts a LEFT JOIN social.creators c ON c.id = a.creator_id ORDER BY a.id`)).rows.map(row => Object.values(row as object)),
            [['jjayallday', 'เจออเดย์'], ['jjayallday', 'เจออเดย์'], ['jjay_allday', 'เจออเดย์'], ['61556256427964', 'เจออเดย์'], ['other', null]]);
    } finally { await pg.close(); }
});

test('YouTube handles may be Thai; the other platforms keep their own rules', () => {
    assert.equal(normalizeHandle('@ปะป๊าออเดย์', 'youtube'), 'ปะป๊าออเดย์');
    assert.equal(normalizeHandle('papa.allday', 'instagram'), 'papa.allday');
    for (const platform of ['tiktok', 'instagram', 'facebook']) assert.throws(() => normalizeHandle('ปะป๊าออเดย์', platform));
    for (const bad of ['ปะ ป๊า', 'ปะป๊า/x', 'ปะป๊า?x', 'ab']) assert.throws(() => normalizeHandle(bad, 'youtube'), bad);
});
