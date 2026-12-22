import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApifyClient, type ActorCall, type ApifyRunner, type Json } from '../src/collectors/apify';
import { InstagramCollector, parseInstagramPost } from '../src/collectors/instagram';
import { FacebookCollector, facebookPageUrl, parseFacebookPost, parsePageMeta } from '../src/collectors/facebook';
import { backfillPosts } from '../src/importApifyBackfill';
import { apifySettings } from '../src/services/apifySettings';
import { SyncService } from '../src/services/syncService';
import { SyncStore } from '../src/services/syncStore';
import { readSyncConfig } from '../src/services/syncConfig';
import { apifyConfig } from '../src/services/syncRuntime';
import { SyncError } from '../src/services/syncTypes';
import { createDatabase } from './helpers/legacyFixture';

const TOKEN = 'apify_api_' + 'a'.repeat(36);

const igPost = (shortCode: string, extra: Json = {}): Json => ({
    id: '4047457847024908028', shortCode, type: 'Video', productType: 'clips', timestamp: '2026-12-08T07:24:51.000Z',
    url: `https://www.instagram.com/p/${shortCode}/`, displayUrl: 'https://scontent.cdninstagram.com/v/cover.jpg',
    videoDuration: 92.646172, videoPlayCount: 35201, likesCount: 948, commentsCount: 1, caption: 'จะโดนจับได้มั้ย???',
    ownerUsername: 'jjay_allday', isPinned: false, ...extra });
const fbPost = (postId: string, extra: Json = {}): Json => ({
    postId, time: '2026-12-17T07:56:22.000Z', url: 'https://www.facebook.com/reel/1751548043197107/',
    topLevelUrl: `https://www.facebook.com/61556256427964/posts/${postId}`, text: 'แกล้งป๊ากินพริก', likes: 2340, comments: 6, shares: 2,
    viewsCount: 83477, videoPostViewCount: 44124, isVideo: true, reactionLikeCount: 2312, reactionLoveCount: 20, reactionHahaCount: 8,
    facebookId: '61556256427964', media: [{ thumbnail: 'https://scontent.xx.fbcdn.net/v/thumb.jpg' }], ...extra });
const PAGE = `<html><head><meta property="og:title" content="&#xe40;&#xe08;&#xe2d;&#xe2d;&#xe40;&#xe14;&#xe22;&#xe4c;" />
<meta property="og:image" content="https://scontent.xx.fbcdn.net/v/avatar.jpg?x=1&amp;y=2" />
<meta property="og:description" content="&#xe40;&#xe08;&#xe2d;&#xe2d;&#xe40;&#xe14;&#xe22;&#xe4c;. 102,263 followers &#xb7; 43,648 talking about this." /></head></html>`;

/** An Apify runner that records each call and answers by actor name. */
function runner(answers: Record<string, Json[] | SyncError>) {
    const calls: ActorCall[] = [];
    const apify: ApifyRunner = {
        async run(call) {
            calls.push(call);
            const answer = answers[call.actor];
            if (answer instanceof SyncError) throw answer;
            return answer ?? [];
        },
    };
    return { apify, calls };
}

test('Instagram posts map plays to views and keep hidden likes as NULL', () => {
    const post = parseInstagramPost(igPost('DgrdXevSXb8'));
    assert.deepEqual({ id: post.postId, format: post.format, views: post.views, likes: post.likes, comments: post.comments, duration: post.duration, url: post.url },
        { id: 'DgrdXevSXb8', format: 'reel', views: 35201, likes: 948, comments: 1, duration: 93, url: 'https://www.instagram.com/p/DgrdXevSXb8/' });
    assert.equal(parseInstagramPost(igPost('DgrdXevSXb9', { likesCount: -1 })).likes, null);
    assert.equal(parseInstagramPost(igPost('DgrdXevSXc0', { type: 'Sidecar', productType: 'carousel_container' })).format, 'carousel');
    assert.throws(() => parseInstagramPost(igPost('bad code!')), /Instagram/);
});

test('Facebook posts keep total reactions as likes and the split in extra', () => {
    const post = parseFacebookPost(fbPost('122330917418208547'));
    assert.equal(post.format, 'reel');
    assert.equal(post.views, 83477);
    assert.equal(post.likes, 2340);
    assert.equal(post.shares, 2);
    assert.deepEqual(post.extra, { reactions: { like: 2312, love: 20, haha: 8 }, videoViews: 44124 });
    // The actor leaves comments out of posts that have none.
    const { comments: _ignored, ...noComments } = fbPost('122330917418208548');
    assert.equal(parseFacebookPost(noComments).comments, 0);
});

test('Facebook page meta gives the exact follower count in English or Thai', () => {
    assert.deepEqual(parsePageMeta(PAGE), { name: 'เจออเดย์', image: 'https://scontent.xx.fbcdn.net/v/avatar.jpg?x=1&y=2', followers: 102263, talkingAbout: 43648 });
    const thai = '<meta property="og:description" content="เจออเดย์. ผู้ติดตาม 102,258 คน · 43,648 คนกำลังพูดถึงสิ่งนี้" />';
    assert.equal(parsePageMeta(thai).followers, 102258);
    assert.equal(parsePageMeta('<html></html>').followers, null);
    assert.equal(facebookPageUrl('61556256427964'), 'https://www.facebook.com/p/page-61556256427964/');
});

test('Apify refuses a run that would spend past the budget minus the reserve', async () => {
    const requests: string[] = [];
    const fetcher = async (url: URL) => {
        requests.push(url.pathname);
        if (url.pathname.endsWith('/users/me/limits')) return Response.json({ data: { limits: { maxMonthlyUsageUsd: 5 }, current: { monthlyUsageUsd: 4.85 } } });
        return Response.json([{ ok: true }], { status: 201 });
    };
    const client = new ApifyClient(TOKEN, { monthlyUsd: null, reserveUsd: 0.1 }, fetcher);
    await assert.rejects(client.run({ actor: 'apify/instagram-post-scraper', input: {}, maxChargeUsd: 0.06, timeoutSecs: 60 }),
        (error: SyncError) => error.code === 'BUDGET_EXHAUSTED');
    assert.deepEqual(await client.run({ actor: 'apify/instagram-post-scraper', input: {}, maxChargeUsd: 0.04, timeoutSecs: 60 }), [{ ok: true }]);
    assert.ok(requests.at(-1)!.includes('/acts/apify~instagram-post-scraper/run-sync-get-dataset-items'));
    // A lower own budget wins over the plan's limit.
    const tight = new ApifyClient(TOKEN, { monthlyUsd: 4.9, reserveUsd: 0 }, fetcher);
    await assert.rejects(tight.run({ actor: 'apify/facebook-posts-scraper', input: {}, maxChargeUsd: 0.06, timeoutSecs: 60 }), /Apify/);
    assert.throws(() => new ApifyClient('not-a-token', { monthlyUsd: null, reserveUsd: 0 }), /APIFY_TOKEN/);
});

test('Instagram sync saves the profile and newest posts with no older-page scan', async () => {
    const { pg, database } = await createDatabase();
    const { apify, calls } = runner({
        'apify/instagram-profile-scraper': [{ id: '70267252167', username: 'jjay_allday', fullName: 'เจออเดย์', followersCount: 78123, postsCount: 706, verified: false }],
        'apify/instagram-post-scraper': [igPost('DgrdXevSXb8'), igPost('DgrdXevSXb9', { ownerUsername: 'someone_else' })],
    });
    const service = new SyncService(new SyncStore(database, 'instagram', 8), new InstagramCollector(apify, 12), apifyConfig(readSyncConfig({})), async () => {});
    const result = await service.run('@JJAY_ALLDAY', 'scheduler', 'rotating');
    assert.equal(result.run?.status, 'succeeded');
    assert.deepEqual(calls.map(call => call.actor), ['apify/instagram-profile-scraper', 'apify/instagram-post-scraper']);
    assert.equal(calls[1].input.resultsLimit, 12);
    const posts = await pg.query<{ platform_post_id: string; views: string }>(`SELECT p.platform_post_id, s.views FROM social.posts p JOIN social.post_snapshots s ON s.post_id=p.id`);
    assert.deepEqual(posts.rows.map(row => [row.platform_post_id, Number(row.views)]), [['DgrdXevSXb8', 35201]]);
    const account = await pg.query<{ followers: string; platform_id: string }>(`SELECT s.followers, a.platform_id FROM social.accounts a JOIN social.account_snapshots s ON s.account_id=a.id`);
    assert.deepEqual([Number(account.rows[0].followers), account.rows[0].platform_id], [78123, '70267252167']);
});

test('Facebook sync keeps the posts when the page cannot be read, and marks the run partial', async () => {
    const { pg, database } = await createDatabase();
    const { apify } = runner({ 'apify/facebook-posts-scraper': [fbPost('122330917418208547')] });
    let page = { status: 200, url: 'https://www.facebook.com/p/page-61556256427964/', body: PAGE };
    const collector = new FacebookCollector(apify, 6, async () => page);
    const service = new SyncService(new SyncStore(database, 'facebook', 8), collector, apifyConfig(readSyncConfig({})), async () => {});
    assert.equal((await service.run('61556256427964', 'manual', 'latest')).run?.status, 'succeeded');
    assert.equal((await pg.query<{ display_name: string }>('SELECT display_name FROM social.accounts')).rows[0].display_name, 'เจออเดย์');

    page = { status: 200, url: 'https://www.facebook.com/login/?next=x', body: '<html></html>' };
    await pg.query('DELETE FROM social.account_snapshots');
    const second = await service.run('61556256427964', 'backfill', 'backfill');
    assert.equal(second.run?.status, 'partial');
    assert.equal(second.run?.error_code, 'FALLBACK_SOURCE');
    // The stored name survives a day without page data; followers are NULL, never 0.
    assert.equal((await pg.query<{ display_name: string }>('SELECT display_name FROM social.accounts')).rows[0].display_name, 'เจออเดย์');
    assert.equal((await pg.query<{ followers: string | null }>('SELECT followers FROM social.account_snapshots')).rows[0].followers, null);
    assert.equal(Number((await pg.query<{ n: string }>('SELECT COUNT(*) AS n FROM social.post_snapshots')).rows[0].n), 1);
});

test('A spent Apify budget fails the run without saving a profile', async () => {
    const { database } = await createDatabase();
    const { apify } = runner({ 'apify/instagram-profile-scraper': new SyncError('BUDGET_EXHAUSTED', 'งบหมด') });
    const service = new SyncService(new SyncStore(database, 'instagram', 8), new InstagramCollector(apify), apifyConfig(readSyncConfig({})), async () => {});
    const result = await service.run('jjay_allday', 'scheduler', 'rotating');
    assert.equal(result.run?.status, 'failed');
    assert.equal(result.run?.error_code, 'BUDGET_EXHAUSTED');
});

test('Backfill import keeps the account\'s own readable posts once each', () => {
    const items = [igPost('DgrdXevSXb8'), igPost('DgrdXevSXb8'), igPost('DgrdXevSXb9', { ownerUsername: 'other' }), { error: 'not_found' }, igPost('??')];
    const { posts, skipped } = backfillPosts('instagram', 'jjay_allday', items);
    assert.deepEqual(posts.map(post => post.postId), ['DgrdXevSXb8']);
    assert.equal(skipped, 3);
    const fb = backfillPosts('facebook', '61556256427964', [fbPost('122330917418208547'), fbPost('122330917418208549', { facebookId: '1' })]);
    assert.deepEqual([fb.posts.length, fb.skipped], [1, 1]);
    assert.throws(() => backfillPosts('tiktok', 'demo', []), /instagram and facebook/);
});

test('Apify settings reject values outside their range', () => {
    assert.deepEqual(apifySettings({}), { monthlyUsd: null, reserveUsd: 0.1, instagramPosts: 12, facebookPosts: 6 });
    assert.equal(apifySettings({ APIFY_MONTHLY_BUDGET_USD: '4.5' }).monthlyUsd, 4.5);
    assert.throws(() => apifySettings({ APIFY_FACEBOOK_POSTS: '500' }), /APIFY_FACEBOOK_POSTS/);
    assert.throws(() => apifySettings({ APIFY_RESERVE_USD: '-1' }), /APIFY_RESERVE_USD/);
});
