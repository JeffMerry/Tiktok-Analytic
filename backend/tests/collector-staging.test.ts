import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import axios from 'axios';
import { StagingCollection, type StageBinding } from '../src/collectors/stagingCollection';
import { createTikwmFallback } from '../src/collectors/tikwmFallback';
import { TikTokCollector } from '../src/collectors/tiktokCollector';
import { CollectorError, type Collector } from '../src/collectors/types';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import { discoverYouTubeArchive } from '../src/collectors/youtubeArchive';
import { createStagingScheduler } from '../src/collectors/stagingScheduler';
import { reportingDate } from '../src/services/reporting';
import { createFixture } from './helpers/multiplatformFixture';

const tikTokId = '7510000000000000000';
const youtubeId = 'jNQXAC9IVRw';
const channelId = 'UC4QobU6STFB0P71PMvOGN5A';

async function setup(platform: StageBinding['platform'], retentionDays = 1) {
    const fixture = await createFixture();
    const { query } = fixture;
    try {
        const sql = await readFile(path.join(__dirname, '../staging/collector-schema.sql'), 'utf8');
        await query(sql);
        await query(sql);
        const binding: StageBinding = {
            platform, handle: platform === 'tiktok' ? 'tiktok' : 'jawed',
            workspaceId: '20000000-0000-4000-8000-000000000001', accountId: '20000000-0000-4000-8000-000000000002',
        };
        const creatorId = '20000000-0000-4000-8000-000000000003';
        await query('INSERT INTO analytics_v2.workspaces(id,name) VALUES($1,$2)', [binding.workspaceId, 'collector fixture']);
        await query('INSERT INTO analytics_v2.creators(id,workspace_id,display_name) VALUES($1,$2,$3)', [creatorId, binding.workspaceId, binding.handle]);
        await query(`INSERT INTO analytics_v2.platform_accounts(id,workspace_id,creator_id,platform,current_handle,identity_status)
            VALUES($1,$2,$3,$4,$5,'handle_only')`, [binding.accountId, binding.workspaceId, creatorId, platform, binding.handle]);
        const policy = async (provider: string) => (await query<{ id: string }>(`INSERT INTO analytics_v2.source_policy_versions
            (provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference,expires_at)
            VALUES($1,'local_staging','collector-fixture','["sync"]',$2,now(),now(),'fixture',now()+make_interval(days=>$2::int+2)) RETURNING id`,
            [provider, retentionDays])).rows[0].id;
        return { ...fixture, binding, primary: await policy('yt_dlp'), fallback: await policy('tiktok_rapidapi') };
    } catch (error) { await fixture.pg.close(); throw error; }
}

test('YouTube discovery and daily observations are idempotent and preserve nullable metrics', async t => {
    const fixture = await setup('youtube');
    t.after(() => fixture.pg.close());
    const { binding, query } = fixture;
    let detailCalls = 0;
    let subscribers: number | undefined;
    const collector = new YouTubeCollector(async (_url, request) => {
        if ('listLimit' in request) {
            return { channel_id: channelId, uploader_id: '@jawed', entries: Array.from({ length: request.listLimit }, () => ({ id: youtubeId })) };
        }
        detailCalls++;
        return { id: youtubeId, channel_id: channelId, uploader_id: '@jawed',
            upload_date: '20050423', view_count: 0, like_count: 12, channel_follower_count: subscribers };
    });
    const stage = new StagingCollection(query, binding, { collector, policyId: fixture.primary });
    const discovery = await stage.run('discovery', 2);
    assert.equal(discovery.error, null);
    assert.equal(discovery.discovered, 1);
    assert.equal((await stage.run('discovery', 2)).discovered, 0);
    const daily = await stage.run('daily', 2);
    assert.equal(daily.error, null);
    assert.equal(daily.accountObservations, 1);
    assert.equal(daily.videoObservations, 1);
    const repeat = await stage.run('daily', 2);
    assert.equal(repeat.error, null);
    assert.equal(repeat.accountObservations, 0);
    assert.equal(repeat.videoObservations, 0);
    assert.equal(detailCalls, 2);
    subscribers = 100;
    const refreshed = await stage.run('audience', 1, new Date());
    assert.equal(refreshed.error, null);
    assert.equal(refreshed.accountObservations, 1);
    assert.equal((await stage.run('audience', 1, new Date())).accountObservations, 0);
    assert.equal(detailCalls, 3);
    assert.deepEqual((await query(`SELECT audience_count::text,metric_status->>'audience_count' AS status
        FROM analytics_v2.account_observations`)).rows, [{ audience_count: '100', status: 'rounded' }]);
    const snapshots = await query(`SELECT views_count::text,likes_count::text,comments_count::text,
        shares_count::text,saves_count::text,source_provider,metric_status FROM analytics_v2.publication_observations`);
    assert.deepEqual(snapshots.rows, [{ views_count: '0', likes_count: '12', comments_count: null, shares_count: null, saves_count: null,
        source_provider: 'yt_dlp', metric_status: { views_count: 'exact', likes_count: 'precision_unknown',
            comments_count: 'not_returned', shares_count: 'unsupported', saves_count: 'unsupported' } }]);
    assert.deepEqual((await query('SELECT published_at,published_date::text FROM analytics_v2.publications')).rows,
        [{ published_at: null, published_date: '2005-04-23' }]);
});

test('TikTok uses the existing Axios provider only after transient primary failure and attributes fallback rows correctly', async t => {
    const fixture = await setup('tiktok');
    t.after(() => fixture.pg.close());
    const { binding, query } = fixture;
    const primary = new TikTokCollector(async () => { throw new CollectorError('NETWORK_ERROR'); });
    const paths: string[] = [];
    const client = axios.create({ adapter: async config => {
        paths.push(config.url!);
        const data = config.url === '/user/info'
            ? { user: { uniqueId: 'tiktok', nickname: 'TikTok' }, stats: { followerCount: '12', heartCount: 14, videoCount: 1 } }
            : { videos: [{ video_id: tikTokId, create_time: 1_700_000_000, play_count: 0, digg_count: 3, comment_count: 0, share_count: 0 }],
                hasMore: false };
        return { config, headers: {}, status: 200, statusText: 'OK', data: { code: 0, data } };
    } });
    const stage = new StagingCollection(query, binding, { collector: primary, policyId: fixture.primary },
        { collector: createTikwmFallback(client), policyId: fixture.fallback });
    assert.equal((await stage.run('discovery', 1)).discovered, 1);
    assert.equal((await stage.run('discovery', 1)).discovered, 0);
    const daily = await stage.run('daily', 1);
    assert.equal(daily.error, null);
    assert.equal(daily.accountObservations, 1);
    assert.equal(daily.videoObservations, 1);
    assert.deepEqual(daily.sources.map(source => [source.provider, source.succeeded, source.failed]),
        [['yt_dlp', 0, 2], ['tiktok_rapidapi', 2, 0]]);
    assert.equal((await stage.run('daily', 1)).videoObservations, 0);
    assert.deepEqual(paths, ['/user/posts', '/user/posts', '/user/info', '/user/posts']);
    const snapshots = await query(`SELECT views_count::text,saves_count::text,source_provider,metric_status->>'saves_count' AS saves_status
        FROM analytics_v2.publication_observations`);
    assert.deepEqual(snapshots.rows, [{ views_count: '0', saves_count: null, source_provider: 'tiktok_rapidapi', saves_status: 'not_returned' }]);
});

test('access denial and rate limit halt the account without calling fallback', async t => {
    const fixture = await setup('tiktok');
    t.after(() => fixture.pg.close());
    const unexpected = async () => assert.fail('fallback should never run');
    const fallback: Collector = { getAccount: unexpected, discoverVideos: unexpected, getVideoDetails: unexpected };
    for (const code of ['ACCESS_DENIED', 'RATE_LIMIT'] as const) {
        const collector = new TikTokCollector(async () => { throw new CollectorError(code); });
        const stage = new StagingCollection(fixture.query, fixture.binding, { collector, policyId: fixture.primary },
            { collector: fallback, policyId: fixture.fallback });
        const report = await stage.run('discovery', 1);
        assert.equal(report.error, code);
        assert.deepEqual(report.sources.map(source => source.provider), ['yt_dlp']);
    }
    assert.equal((await fixture.query('SELECT id FROM analytics_v2.publications')).rows.length, 0);
});

test('a partial daily run resumes missing publications without overwriting a completed observation', async t => {
    const fixture = await setup('tiktok');
    t.after(() => fixture.pg.close());
    const ids = [tikTokId, '7510000000000000001'];
    const detailCalls: string[] = [];
    const collector = new TikTokCollector(async (url, request) => {
        if ('listLimit' in request) return { entries: ids.slice(0, request.listLimit).map(id => ({ id })) };
        const id = url.split('/').at(-1)!;
        detailCalls.push(id);
        if (detailCalls.length === 2) throw new CollectorError('EXTRACTOR_FAILED');
        return { id, uploader: 'tiktok', view_count: detailCalls.length };
    });
    const stage = new StagingCollection(fixture.query, fixture.binding, { collector, policyId: fixture.primary });
    assert.equal((await stage.run('discovery', 2)).discovered, 2);
    const partial = await stage.run('daily', 2);
    assert.equal(partial.error, 'EXTRACTOR_FAILED');
    assert.equal(partial.videoObservations, 1);
    const resumed = await stage.run('daily', 2);
    assert.equal(resumed.error, null);
    assert.equal(resumed.accountObservations, 0);
    assert.equal(resumed.videoObservations, 1);
    assert.equal(detailCalls[2], detailCalls[1]);
    assert.notEqual(detailCalls[2], detailCalls[0]);
    const rows = await fixture.query(`SELECT views_count::text FROM analytics_v2.publication_observations ORDER BY views_count`);
    assert.deepEqual(rows.rows, [{ views_count: '1' }, { views_count: '3' }]);
});

test('scheduled access denial blocks further collection for the account even after midnight', async t => {
    const fixture = await setup('tiktok');
    t.after(() => fixture.pg.close());
    let requests = 0;
    const collector = new TikTokCollector(async () => {
        requests++;
        throw new CollectorError('ACCESS_DENIED');
    });
    const stage = new StagingCollection(fixture.query, fixture.binding, { collector, policyId: fixture.primary });
    const beforeMidnight = new Date('2026-12-19T16:59:59Z');
    const atMidnight = new Date('2026-12-19T17:00:00Z');
    const first = await stage.run('discovery', 1, beforeMidnight);
    assert.equal(first.recordDate, '2026-12-19');
    assert.equal(first.error, 'ACCESS_DENIED');
    assert.equal((await stage.run('discovery', 1, beforeMidnight)).skipped, 'ACCOUNT_BLOCKED');
    assert.equal((await stage.run('daily', 1, beforeMidnight)).skipped, 'ACCOUNT_BLOCKED');
    assert.equal(requests, 1);
    const nextDay = await stage.run('discovery', 1, atMidnight);
    assert.equal(nextDay.recordDate, '2026-12-20');
    assert.equal(nextDay.skipped, 'ACCOUNT_BLOCKED');
    assert.equal(requests, 1);
});

test('scheduled transient timeout retries the primary once when no Axios fallback is configured', async t => {
    const fixture = await setup('tiktok');
    t.after(() => fixture.pg.close());
    let requests = 0;
    const collector = new TikTokCollector(async () => {
        requests++;
        if (requests === 1) throw new CollectorError('PROCESS_TIMEOUT');
        return { entries: [{ id: tikTokId }] };
    });
    const stage = new StagingCollection(fixture.query, fixture.binding, { collector, policyId: fixture.primary });
    const date = new Date('2026-12-19T17:00:00Z');
    const result = await stage.run('discovery', 1, date);
    assert.equal(result.error, null);
    assert.equal(result.discovered, 1);
    assert.equal(result.sources[0]?.failed, 1);
    assert.equal((await stage.run('discovery', 1, date)).skipped, 'DISCOVERY_COMPLETE');
    assert.equal(requests, 2);
});

test('YouTube archive deduplicates videos across tabs and stops on a restricted tab', async () => {
    const shortsId = 'anotherId01';
    const archive = await discoverYouTubeArchive(async url => {
        if (url.endsWith('/streams')) throw new CollectorError('ARCHIVE_TAB_MISSING');
        return { channel_id: channelId, entries: [
            { id: youtubeId }, ...(url.endsWith('/shorts') ? [{ id: shortsId }, { id: 'anotherId02', availability: 'unlisted' }] : []),
        ] };
    }, 'jawed', channelId);
    assert.deepEqual(archive.videoIds, [youtubeId, shortsId]);
    assert.deepEqual(archive.tabs, { videos: 1, shorts: 2, streams: 0 });
    const calls: string[] = [];
    await assert.rejects(discoverYouTubeArchive(async url => {
        calls.push(url);
        if (url.endsWith('/shorts')) throw new CollectorError('RATE_LIMIT');
        return { channel_id: channelId, entries: [{ id: youtubeId }] };
    }, 'jawed', channelId), { code: 'RATE_LIMIT' });
    assert.equal(calls.length, 2);
});

test('YouTube archive writes share the same daily uniqueness with scheduled collection', async t => {
    const fixture = await setup('youtube');
    t.after(() => fixture.pg.close());
    const shortsId = 'anotherId01';
    let detailsRequested = 0;
    const collector = new YouTubeCollector(async (url, request) => {
        if ('listLimit' in request) return { channel_id: channelId, uploader_id: '@jawed', channel_follower_count: 100,
            entries: [{ id: youtubeId }, { id: shortsId }].slice(0, request.listLimit) };
        detailsRequested++;
        return { id: new URL(url).searchParams.get('v'), channel_id: channelId, uploader_id: '@jawed', view_count: 70 };
    });
    const stage = new StagingCollection(fixture.query, fixture.binding, { collector, policyId: fixture.primary });
    assert.equal((await stage.run('discovery', 1)).discovered, 1);
    assert.equal((await stage.run('daily', 1)).videoObservations, 1);
    const catalog = await collector.discoverVideos('jawed', 2);
    assert.equal((await stage.runBackfill({ catalog })).discovered, 1);
    const backfill = await stage.runBackfill({ videoIds: [youtubeId, shortsId] });
    assert.equal(backfill.error, null);
    assert.equal(backfill.videoObservations, 1);
    assert.equal((await stage.runBackfill({ catalog })).discovered, 0);
    assert.equal((await stage.runBackfill({ videoIds: [youtubeId, shortsId] })).videoObservations, 0);
    assert.equal((await stage.run('daily', 2)).videoObservations, 0);
    assert.equal(detailsRequested, 2);
    assert.deepEqual((await fixture.query(`SELECT run_mode,count(*)::int amount FROM analytics_v2.publication_observations
        GROUP BY run_mode ORDER BY run_mode`)).rows, [{ run_mode: 'backfill', amount: 1 }, { run_mode: 'sync', amount: 1 }]);
});

test('old-video rotation reserves seven-day and next-day revisits while keeping space for other clips', async t => {
    const fixture = await setup('youtube', 8);
    t.after(() => fixture.pg.close());
    const { binding, query } = fixture;
    const due = 'anotherId01', unseen = 'anotherId02', next = 'anotherId03';
    const ids = [youtubeId, due, unseen, next];
    const fetched: string[] = [];
    const collector = new YouTubeCollector(async (url, request) => {
        if ('listLimit' in request) return { channel_id: channelId, channel_follower_count: 100,
            entries: ids.slice(0, request.listLimit).map(id => ({ id })) };
        const id = new URL(url).searchParams.get('v')!;
        fetched.push(id);
        return { id, channel_id: channelId, uploader_id: '@jawed', view_count: 170 };
    });
    const stage = new StagingCollection(query, binding, { collector, policyId: fixture.primary }, undefined, true);
    const now = new Date(), date = reportingDate(now);
    const tomorrow = new Date(now.getTime() + 86_400_000);
    assert.equal((await stage.run('discovery', 4)).discovered, 4);
    await query(`UPDATE analytics_v2.publications SET published_date=CASE WHEN external_publication_id=$1 THEN $2::date ELSE $2::date-30 END
        WHERE workspace_id=$3`, [youtubeId, date, binding.workspaceId]);
    assert.equal((await stage.runBackfill({ videoIds: [due] })).videoObservations, 1);
    await query(`UPDATE analytics_v2.publication_observations SET record_date=$1::date-7,views_count=100,
        observed_at=observed_at-interval '7 days',fetched_at=fetched_at-interval '7 days',expires_at=expires_at-interval '7 days'
        WHERE workspace_id=$2`, [date, binding.workspaceId]);
    fetched.length = 0;
    const recent = await stage.run('daily', 2, now);
    assert.equal(recent.videoObservations, 1);
    assert.deepEqual(fetched, [youtubeId]);

    const scheduler = createStagingScheduler(query, [{ binding, collection: stage }], { oldVideos: true, limit: 2 });
    try {
        const first = (await scheduler.runNow(now)).accounts[0];
        assert.equal(first.discovery, undefined);
        assert.equal(first.oldVideos?.videoObservations, 2);
        assert.equal(first.oldVideos?.accountObservations, 0);
        const [,, previouslyUnseen] = fetched;
        assert.equal(fetched[1], due);
        assert.ok([unseen, next].includes(previouslyUnseen));
        assert.equal((await scheduler.runNow(now)).accounts[0].oldVideos?.skipped, 'OLD_VIDEOS_COMPLETE');
        assert.equal(fetched.length, 3);
        const secondScheduler = createStagingScheduler(query, [{ binding, collection: stage }], { oldVideos: true, limit: 3 });
        try {
            const secondDay = (await secondScheduler.runNow(tomorrow)).accounts[0];
            assert.equal(secondDay.oldVideos?.videoObservations, 3);
            assert.ok([due, previouslyUnseen].includes(fetched[3]), 'a clip measured yesterday gets the first slot');
            assert.equal(fetched[4], previouslyUnseen === unseen ? next : unseen);
            assert.equal((await secondScheduler.runNow(tomorrow)).accounts[0].oldVideos?.skipped, 'OLD_VIDEOS_COMPLETE');
        } finally { await secondScheduler.stop(); }
        assert.ok(!fetched.slice(1).includes(youtubeId));
        const report = await query(`SELECT COUNT(*)::int AS snapshots, MIN(extract(epoch from o.expires_at-o.fetched_at))::int AS retention
            FROM analytics_v2.publication_observations o JOIN analytics_v2.ingestion_runs r ON r.id=o.ingestion_run_id
            WHERE r.source='collector-stage-old-videos'`);
        assert.deepEqual(report.rows, [{ snapshots: 5, retention: 691200 }]);
    } finally { await scheduler.stop(); }
});
