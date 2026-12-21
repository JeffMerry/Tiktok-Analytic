import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { YouTubeCollector, durationSeconds } from '../src/collectors/youtube';
import { createSocialRouter } from '../src/routes/social';
import { SyncService } from '../src/services/syncService';
import { SyncStore } from '../src/services/syncStore';
import { readSyncConfig } from '../src/services/syncConfig';
import { youtubeConfig } from '../src/services/syncRuntime';
import { SyncError } from '../src/services/syncTypes';
import { createDatabase } from './helpers/legacyFixture';

const KEY = 'test-key-0123456789abcdef';
const CHANNEL = 'UCO-tPBsrgITlo9MrM2XjnnA';
const UPLOADS = 'UUO-tPBsrgITlo9MrM2XjnnA';
const id = (n: number) => ('vid' + String(n).padStart(8, '0')).slice(0, 11);

/** A fake YouTube Data API with `count` public uploads, 50 per page, plus one private and one foreign clip. */
function fakeApi(count: number, overrides: { status?: number; reason?: string } = {}) {
    const calls: string[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetcher = async (url: URL, init: RequestInit) => {
        assert.equal((init.headers as Record<string, string>)['x-goog-api-key'], KEY);
        assert.equal(url.searchParams.has('key'), false, 'the key never appears in a URL');
        const endpoint = url.pathname.split('/').at(-1)!;
        calls.push(endpoint + (url.searchParams.get('pageToken') ? ':' + url.searchParams.get('pageToken') : ''));
        if (overrides.status) return json({ error: { errors: [{ reason: overrides.reason }] } }, overrides.status);
        if (endpoint === 'channels') return json({ items: url.searchParams.get('forHandle') === '@jjayallday' ? [{
            id: CHANNEL, snippet: { title: 'เจออเดย์', thumbnails: { medium: { url: 'https://yt3.ggpht.com/a.jpg' } } },
            statistics: { subscriberCount: '1200', viewCount: '98765', videoCount: String(count), hiddenSubscriberCount: false },
            contentDetails: { relatedPlaylists: { uploads: UPLOADS } } }] : [] });
        if (endpoint === 'playlistItems') {
            const start = Number(url.searchParams.get('pageToken') ?? 0);
            const ids = Array.from({ length: Math.min(50, count - start) }, (_, i) => id(start + i));
            if (start === 0) ids.push('private0000', 'foreign0000');
            return json({ items: ids.map(videoId => ({ contentDetails: { videoId } })), ...(start + 50 < count ? { nextPageToken: String(start + 50) } : {}) });
        }
        return json({ items: url.searchParams.get('id')!.split(',').map(videoId => ({
            id: videoId,
            snippet: { channelId: videoId === 'foreign0000' ? 'UCxxxxxxxxxxxxxxxxxxxxxx' : CHANNEL, title: 'คลิป ' + videoId,
                publishedAt: '2026-12-01T05:00:00Z', thumbnails: { medium: { url: 'https://i.ytimg.com/vi/' + videoId + '/mqdefault.jpg' } } },
            status: { privacyStatus: videoId === 'private0000' ? 'private' : 'public' },
            statistics: videoId === id(1) ? { viewCount: '10' } : { viewCount: '100', likeCount: '7', commentCount: '2' },
            contentDetails: { duration: 'PT1M5S' },
        })) });
    };
    return { calls, collector: new YouTubeCollector(KEY, fetcher) };
}

test('YouTube collector reads public clips of the channel only and keeps hidden counters as NULL', async () => {
    const { collector, calls } = fakeApi(60);
    const profile = await collector.profile('jjayallday');
    assert.deepEqual({ ...profile }, { handle: 'jjayallday', platformId: CHANNEL, displayName: 'เจออเดย์', avatarUrl: 'https://yt3.ggpht.com/a.jpg',
        isVerified: false, followers: 1200, likes: null, views: 98765, postsCount: 60 });
    const first = await collector.posts('jjayallday', '0');
    assert.equal(first.posts.length, 50);
    assert.equal(first.nextCursor, '50');
    assert.ok(!first.posts.some(post => post.postId === 'private0000' || post.postId === 'foreign0000'));
    const partial = first.posts.find(post => post.postId === id(1))!;
    assert.deepEqual([partial.views, partial.likes, partial.comments, partial.shares], [10, null, null, null]);
    assert.equal(partial.duration, 65);
    const second = await collector.posts('jjayallday', '50');
    assert.deepEqual([second.posts.length, second.nextCursor], [10, null]);
    assert.deepEqual(calls, ['channels', 'playlistItems', 'videos', 'playlistItems:50', 'videos']);
    await assert.rejects(collector.profile('missing'), (error: unknown) => error instanceof SyncError && error.code === 'ACCOUNT_NOT_FOUND');
    await assert.rejects(fakeApi(1, { status: 403, reason: 'quotaExceeded' }).collector.profile('jjayallday'),
        (error: unknown) => error instanceof SyncError && error.code === 'UPSTREAM_RATE_LIMIT');
    assert.equal(durationSeconds('P1DT2H3M4S'), 93784);
    assert.equal(durationSeconds('P0D'), 0);
    assert.throws(() => new YouTubeCollector('short'));
});

test('a scheduled YouTube run refreshes every clip in one pass and the read API serves it', async () => {
    const { pg, database, query } = await createDatabase();
    let server: Server | undefined;
    try {
        const { collector } = fakeApi(120);
        const service = new SyncService(new SyncStore(database, 'youtube'), collector, youtubeConfig({ ...readSyncConfig({}), delayMs: 0 }), async () => {});
        const result = await service.run('@JJayAllDay', 'scheduler', 'rotating');
        assert.equal(result.run?.status, 'succeeded');
        assert.equal(result.run?.videos_processed, 120);
        assert.equal(result.run?.sweep_completed, true);
        const stored = await pg.query<{ platform_id: string; posts: number }>(`SELECT a.platform_id, COUNT(p.id)::int AS posts
            FROM social.accounts a JOIN social.posts p ON p.account_id=a.id WHERE a.platform='youtube' GROUP BY a.platform_id`);
        assert.deepEqual(stored.rows, [{ platform_id: CHANNEL, posts: 120 }]);

        const app = express().use('/social', createSocialRouter(query));
        server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/social`;
        const summary = await (await fetch(base + '/youtube/jjayallday')).json();
        assert.equal(summary.data.account.display_name, 'เจออเดย์');
        assert.equal(Number(summary.data.latest.followers), 1200);
        assert.equal(summary.data.postsTracked, 120);
        assert.equal(summary.data.retentionDays, 29);
        const page = await (await fetch(base + '/youtube/jjayallday/posts?page=4&sortBy=views&order=DESC')).json();
        assert.deepEqual(page.pagination, { total: 120, page: 4, limit: 30, totalPages: 4 });
        assert.equal(page.data.length, 30);
        assert.equal(page.data.at(-1).post_id, id(1), 'the clip with only a view count sorts last');
        assert.equal(page.data.at(-1).likes, null);
        assert.equal((await fetch(base + '/youtube/nobody')).status, 404);
        assert.equal((await fetch(base + '/myspace/jjayallday')).status, 404);
        assert.equal((await fetch(base + '/youtube/bad%20handle')).status, 400);
    } finally {
        if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
        await pg.close();
    }
});

test('YouTube data older than 29 days is removed and never served; TikTok history is kept', async () => {
    const { pg, query } = await createDatabase();
    try {
        await pg.exec(`
            INSERT INTO social.accounts(id,platform,handle,display_name) VALUES(50,'youtube','ytchannel','YT'),(51,'tiktok','tt','TT');
            INSERT INTO social.posts(id,account_id,platform_post_id,caption,last_seen_at) VALUES
                (500,50,'fresh','Fresh',now()),(501,50,'gone','Gone',now()-interval '40 days'),(510,51,'old','Old',now()-interval '400 days');
            INSERT INTO social.post_snapshots(post_id,date,fetched_at,views) VALUES
                (500,CURRENT_DATE,now(),10),(500,CURRENT_DATE-30,now()-interval '30 days',5),(501,CURRENT_DATE-40,now()-interval '40 days',1),
                (510,CURRENT_DATE-400,now()-interval '400 days',3);
            INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers) VALUES
                (50,CURRENT_DATE-30,now()-interval '30 days',1),(51,CURRENT_DATE-400,now()-interval '400 days',2);`);
        // Before cleanup, the read API already hides expired YouTube rows.
        const app = express().use('/social', createSocialRouter(query));
        const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        try {
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/social`;
            const posts = await (await fetch(base + '/youtube/ytchannel/posts')).json();
            assert.deepEqual(posts.data.map((row: { post_id: string; views: unknown }) => [row.post_id, Number(row.views)]), [['fresh', 10]]);
            assert.equal((await (await fetch(base + '/youtube/ytchannel')).json()).data.latest, null);
        } finally { await new Promise<void>(resolve => server.close(() => resolve())); }

        await pg.exec('SELECT social.purge_expired()');
        const left = await pg.query(`SELECT platform_post_id FROM social.posts ORDER BY id`);
        assert.deepEqual(left.rows.map(row => row.platform_post_id), ['fresh', 'old']);
        assert.equal((await pg.query(`SELECT * FROM social.post_snapshots WHERE post_id=500`)).rows.length, 1);
        assert.equal((await pg.query(`SELECT * FROM social.account_snapshots`)).rows.length, 1, 'only the TikTok snapshot remains');
        assert.deepEqual((await pg.query(`SELECT display_name FROM social.accounts ORDER BY id`)).rows, [{ display_name: null }, { display_name: 'TT' }]);
    } finally { await pg.close(); }
});

test('unexpired YouTube data from the old standalone script is imported once', async () => {
    const { pg } = await createDatabase();
    try {
        await pg.exec(`
            INSERT INTO analytics_v2.workspaces(id,name) VALUES('5001cadc-208d-4b3c-a396-f0085164d4b8','W');
            INSERT INTO analytics_v2.creators(id,workspace_id,display_name) VALUES('00000000-0000-4000-8000-0000000000c1','5001cadc-208d-4b3c-a396-f0085164d4b8','C');
            INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference)
                VALUES('00000000-0000-4000-8000-0000000000a1','youtube_data_api','youtube_data_api_public_daily','v1','["sync"]',29,now(),now(),'test');
            INSERT INTO analytics_v2.platform_accounts(id,workspace_id,creator_id,platform,external_account_id,current_handle,identity_status,display_name)
                VALUES('1c151d99-9b7e-47e0-966f-6db54c1cbc92','5001cadc-208d-4b3c-a396-f0085164d4b8','00000000-0000-4000-8000-0000000000c1',
                'youtube','${CHANNEL}','jjayallday','verified','เจออเดย์');
            INSERT INTO analytics_v2.ingestion_runs(id,workspace_id,account_id,provider,source,mode,status,policy_version,access_basis)
                VALUES('00000000-0000-4000-8000-0000000000e1','5001cadc-208d-4b3c-a396-f0085164d4b8','1c151d99-9b7e-47e0-966f-6db54c1cbc92',
                'youtube_data_api','youtube_data_api_public_daily','sync','success','00000000-0000-4000-8000-0000000000a1','youtube_data_api_public_daily');
            INSERT INTO analytics_v2.publications(id,workspace_id,creator_id,account_id,platform,external_publication_id,title,published_at,canonical_url,
                availability,last_seen_at,metadata_fetched_at,metadata_expires_at,source_provider,access_basis,policy_version) VALUES
                ('00000000-0000-4000-8000-0000000000d1','5001cadc-208d-4b3c-a396-f0085164d4b8','00000000-0000-4000-8000-0000000000c1',
                 '1c151d99-9b7e-47e0-966f-6db54c1cbc92','youtube','aaaaaaaaaaa','Live clip','2026-12-01T05:00:00Z','https://www.youtube.com/watch?v=aaaaaaaaaaa',
                 'available',now(),now(),now()+interval '29 days','youtube_data_api','youtube_data_api_public_daily','00000000-0000-4000-8000-0000000000a1'),
                ('00000000-0000-4000-8000-0000000000d2','5001cadc-208d-4b3c-a396-f0085164d4b8','00000000-0000-4000-8000-0000000000c1',
                 '1c151d99-9b7e-47e0-966f-6db54c1cbc92','youtube','bbbbbbbbbbb','Expired clip','2026-10-01T05:00:00Z',NULL,
                 'available',now()-interval '40 days',now()-interval '40 days',now()-interval '11 days','youtube_data_api','youtube_data_api_public_daily','00000000-0000-4000-8000-0000000000a1');
            INSERT INTO analytics_v2.publication_observations(workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,
                record_date,observation_time_basis,source_provider,source_api_version,access_basis,policy_version,expires_at,views_count,likes_count,comments_count,metric_status)
            SELECT '5001cadc-208d-4b3c-a396-f0085164d4b8','1c151d99-9b7e-47e0-966f-6db54c1cbc92','00000000-0000-4000-8000-0000000000d1',
                '00000000-0000-4000-8000-0000000000e1','sync','youtube-data-api-daily-'||v,t,t,(t AT TIME ZONE 'Asia/Bangkok')::date,'fetched_at',
                'youtube_data_api','v3','youtube_data_api_public_daily','00000000-0000-4000-8000-0000000000a1',t+interval '29 days',v,1,0,
                '{"views_count":"exact","likes_count":"exact","comments_count":"exact","shares_count":"unsupported","saves_count":"unsupported"}'
            FROM (VALUES (now()-interval '1 day',100),(now()-interval '2 days',90),(now()-interval '35 days',10)) x(t,v);
            SELECT social.import_analytics_v2_youtube();
            SELECT social.import_analytics_v2_youtube();`);
        const posts = await pg.query(`SELECT p.platform_post_id, p.caption, a.handle, a.platform_id FROM social.posts p JOIN social.accounts a ON a.id=p.account_id`);
        assert.deepEqual(posts.rows, [{ platform_post_id: 'aaaaaaaaaaa', caption: 'Live clip', handle: 'jjayallday', platform_id: CHANNEL }]);
        const snapshots = await pg.query(`SELECT views, shares FROM social.post_snapshots ORDER BY date`);
        assert.deepEqual(snapshots.rows.map(row => [Number(row.views), row.shares]), [[90, null], [100, null]]);
    } finally { await pg.close(); }
});
