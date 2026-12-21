import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createLegacyAnalyticsRouter } from '../src/routes/analytics';
import { createStagingCollectorsRouter } from '../src/routes/stagingCollectors';
import { createStagingCollectorReader } from '../src/collectors/stagingReader';
import { createFixture } from './helpers/multiplatformFixture';
import { handleStagingRequest } from '../../frontend/lib/staging-proxy';

const workspaceId = '30000000-0000-4000-8000-000000000001';
const otherWorkspace = '30000000-0000-4000-8000-000000000002';
const token = 'collector-staging-fixture-token-123456';
const now = new Date('2026-12-19T08:00:00Z');
const auth = { Authorization: `Bearer ${token}` };

test('staging API serves scoped TikTok and YouTube data, filters expired data and preserves legacy responses', async t => {
    const { pg, query } = await createFixture();
    t.after(async () => { await pg.close(); });
    await query(await readFile(path.join(__dirname, '../staging/collector-schema.sql'), 'utf8'));
    for (const id of [workspaceId, otherWorkspace]) {
        await query('INSERT INTO analytics_v2.workspaces(id,name) VALUES($1,$2)', [id, 'fixture']);
    }
    const policy = async (version: string, expiry: string) => (await query<{ id: string }>(`
        INSERT INTO analytics_v2.source_policy_versions
        (provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference,expires_at)
        VALUES('yt_dlp','local_staging',$1,'["sync"]','2026-12-01','2026-12-01','fixture',$2) RETURNING id`,
        [version, expiry])).rows[0].id;
    const active = await policy('active', '2026-12-20T08:00:00Z');
    const expired = await policy('expired', '2026-12-18T08:00:00Z');
    const seed = async (scope: string, platform: 'tiktok' | 'youtube', handle: string, selectedPolicy: string, metricExpires: string) => {
        const creator = (await query<{ id: string }>(`INSERT INTO analytics_v2.creators(workspace_id,display_name)
            VALUES($1,$2) RETURNING id`, [scope, handle])).rows[0].id;
        const account = (await query<{ id: string }>(`INSERT INTO analytics_v2.platform_accounts
            (workspace_id,creator_id,platform,external_account_id,current_handle,display_name,identity_status,source_provider,access_basis,policy_version,metadata_expires_at)
            VALUES($1,$2,$3,$4::text,$4::text,$4::text,'verified','yt_dlp','local_staging',$5,$6) RETURNING id`, [scope, creator, platform, handle, selectedPolicy, metricExpires])).rows[0].id;
        const video = (await query<{ id: string }>(`INSERT INTO analytics_v2.publications
            (workspace_id,account_id,creator_id,platform,external_publication_id,title,source_provider,access_basis,policy_version,metadata_expires_at)
            VALUES($1,$2,$3,$4,$5::text,$5::text,'yt_dlp','local_staging',$6,$7) RETURNING id`, [scope, account, creator, platform, handle, selectedPolicy, metricExpires])).rows[0].id;
        const run = (await query<{ id: string }>(`INSERT INTO analytics_v2.ingestion_runs
            (workspace_id,account_id,provider,source,mode,policy_version,access_basis)
            VALUES($1,$2,'yt_dlp','fixture','sync',$3,'local_staging') RETURNING id`, [scope, account, selectedPolicy])).rows[0].id;
        await query(`INSERT INTO analytics_v2.account_observations
            (workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,
             observation_time_basis,source_provider,access_basis,policy_version,expires_at,metric_status,audience_kind,audience_count)
            VALUES($1,$2,$3,'sync','collector-daily','2026-12-19T03:00:00Z','2026-12-19T03:00:00Z','2026-12-19','fetched_at',
                'yt_dlp','local_staging',$4,$5,'{"audience_count":"exact","views_count":"not_returned","likes_count":"not_returned","publications_count":"not_returned"}',$6,0)`,
            [scope, account, run, selectedPolicy, metricExpires, platform === 'tiktok' ? 'followers' : 'subscribers']);
        await query(`INSERT INTO analytics_v2.publication_observations
            (workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,
             observation_time_basis,source_provider,access_basis,policy_version,expires_at,metric_status,views_count)
            VALUES($1,$2,$3,$4,'sync','collector-daily','2026-12-19T03:00:00Z','2026-12-19T03:00:00Z','2026-12-19','fetched_at',
                'yt_dlp','local_staging',$5,$6,'{"views_count":"exact","likes_count":"not_returned","comments_count":"not_returned","shares_count":"unsupported","saves_count":"unsupported"}',9007199254740993)`,
            [scope, account, video, run, selectedPolicy, metricExpires]);
        return { account, video };
    };
    const expires = '2026-12-20T08:00:00Z';
    const tiktok = await seed(workspaceId, 'tiktok', 'public-tiktok', active, expires);
    const youtube = await seed(workspaceId, 'youtube', 'public-youtube', active, expires);
    await query("UPDATE analytics_v2.publications SET published_date='2026-12-19' WHERE id=$1", [youtube.video]);
    const insertBaseline = await query<{ id: string }>(`WITH baseline_run AS (
        INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis)
        SELECT r.workspace_id,r.account_id,r.provider,r.source,r.mode,r.policy_version,r.access_basis
        FROM analytics_v2.ingestion_runs r JOIN analytics_v2.publication_observations o ON o.ingestion_run_id=r.id
        WHERE o.publication_id=$1 RETURNING id
    ) INSERT INTO analytics_v2.publication_observations
        (workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,
         observation_time_basis,source_provider,access_basis,policy_version,expires_at,metric_status,views_count)
        SELECT workspace_id,account_id,publication_id,baseline_run.id,run_mode,observation_key,
            observed_at-interval '7 days',fetched_at-interval '7 days',record_date-7,observation_time_basis,source_provider,
            access_basis,policy_version,expires_at,metric_status,views_count-321
        FROM analytics_v2.publication_observations CROSS JOIN baseline_run WHERE publication_id=$1 RETURNING id`, [youtube.video]);
    const oldPolicy = await seed(workspaceId, 'youtube', 'expired-policy', expired, expires);
    const oldRows = await seed(workspaceId, 'tiktok', 'expired-observations', active, '2026-12-19T07:59:00Z');
    const outside = await seed(otherWorkspace, 'tiktok', 'outside', active, expires);
    const app = express();
    app.use('/api/v2/analytics', createStagingCollectorsRouter({ workspaceId, token, now: () => now, read: work => work(query) }));
    app.use('/api/analytics', createLegacyAnalyticsRouter(query, { refreshAllowed: false }));
    app.use('/baseline/analytics', createLegacyAnalyticsRouter(query, { refreshAllowed: false }));
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const v2 = (path: string, init: RequestInit = { headers: auth }) => fetch(`${base}/api/v2/analytics/${path}`, init);
    assert.equal((await v2('accounts', {})).status, 401);
    assert.equal((await v2('accounts', { headers: { ...auth, 'X-Workspace-Id': otherWorkspace } })).status, 403);
    assert.equal((await v2('accounts', { method: 'POST', headers: auth })).status, 405);
    assert.equal((await v2('accounts?platform=tiktok&platform=youtube')).status, 400);
    assert.equal((await v2(`accounts/${outside.account}/publications`)).status, 404);
    assert.equal((await v2(`accounts/${outside.account}/overview`)).status, 404);
    assert.equal((await v2(`accounts/${tiktok.account}/overview`)).status, 404);
    assert.equal((await v2(`accounts/${youtube.account}/overview?days=91`)).status, 400);
    assert.equal((await v2(`accounts/${tiktok.account}/publications/${youtube.video}/stats`)).status, 404);
    const response = await v2('accounts');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { data } = await response.json();
    assert.deepEqual(data.accounts.map((row: { handle: string }) => row.handle), ['expired-observations','public-tiktok','expired-policy','public-youtube']);
    assert.equal(data.accounts.find((row: { id: string }) => row.id === oldPolicy.account).latest, null);
    assert.equal(data.accounts.find((row: { id: string }) => row.id === oldRows.account).displayName, null);
    const filtered = await (await v2('accounts?platform=youtube')).json();
    assert.equal(filtered.data.accounts.length, 2);
    for (const item of [tiktok, youtube]) {
        const page = await (await v2(`accounts/${item.account}/publications?limit=1`)).json();
        assert.equal(page.data.items.length, 1);
        assert.equal(page.data.items[0].latest.metrics.views.value, '9007199254740993');
        assert.deepEqual(page.data.items[0].latest.metrics.saves, { value: null, status: 'unsupported' });
        const comparison = page.data.items[0].viewsChange7d;
        if (item === youtube) {
            assert.equal(comparison.views, '321');
            assert.equal(comparison.fromDate, '2026-12-12');
            assert.equal(comparison.toDate, '2026-12-19');
            assert.equal(comparison.days, 7);
            assert.equal(new Date(comparison.fromObservedAt).toISOString(), '2026-12-12T03:00:00.000Z');
        } else assert.equal(comparison, null);
        const videoStats = await (await v2(`accounts/${item.account}/publications/${item.video}/stats?days=1`)).json();
        assert.deepEqual(videoStats.data.observations, [page.data.items[0].latest]);
        const accountStats = await (await v2(`accounts/${item.account}/stats?days=1`)).json();
        assert.equal(accountStats.data.observations[0].metrics.audience.value, '0');
    }
    await query('UPDATE analytics_v2.publication_observations SET views_count=9007199254740994 WHERE id=$1', [insertBaseline.rows[0].id]);
    assert.equal((await (await v2(`accounts/${youtube.account}/publications`)).json()).data.items[0].viewsChange7d, null);
    await query(`UPDATE analytics_v2.publication_observations SET views_count=9007199254740672,record_date=record_date+4,
        observed_at=observed_at+interval '4 days',fetched_at=fetched_at+interval '4 days' WHERE id=$1`, [insertBaseline.rows[0].id]);
    const shorter = (await (await v2(`accounts/${youtube.account}/publications`)).json()).data.items[0].viewsChange7d;
    assert.equal(shorter.views, '321');
    assert.equal(shorter.fromDate, '2026-12-16');
    assert.equal(shorter.days, 3);
    const overview = async () => {
        const response = await v2(`accounts/${youtube.account}/overview?days=7`);
        assert.equal(response.status, 200);
        return (await response.json()).data;
    };
    const noAdjacentDays = await overview();
    assert.equal(noAdjacentDays.trackedClips, 1);
    assert.equal(noAdjacentDays.measuredClips, 1);
    assert.equal(noAdjacentDays.latestViews, '9007199254740993');
    assert.equal(noAdjacentDays.publishedClips, 1);
    assert.equal(noAdjacentDays.medianNewViews, '9007199254740993');
    assert.equal(noAdjacentDays.topPublished[0].id, youtube.video);
    assert.equal(noAdjacentDays.daily.length, 7);
    assert.ok(noAdjacentDays.daily.every((point: { views: string | null; clips: number }) => point.views === null && point.clips === 0));
    await query(`UPDATE analytics_v2.publication_observations SET record_date=record_date+2,
        observed_at=observed_at+interval '2 days',fetched_at=fetched_at+interval '2 days' WHERE id=$1`, [insertBaseline.rows[0].id]);
    assert.deepEqual((await overview()).daily.at(-1), { date: '2026-12-19', views: '321', clips: 1 });
    assert.equal((await overview()).observedViews, '321');
    assert.equal((await overview()).observedClips, 1);
    assert.equal((await overview()).topChanges[0].views, '321');
    assert.equal((await overview()).comparison.clips, 0);
    await query('UPDATE analytics_v2.publication_observations SET views_count=9007199254740993 WHERE id=$1', [insertBaseline.rows[0].id]);
    assert.deepEqual((await overview()).daily.at(-1), { date: '2026-12-19', views: '0', clips: 1 });
    await query(`UPDATE analytics_v2.publication_observations SET expires_at='2026-12-19T07:59:00Z' WHERE id=$1`, [insertBaseline.rows[0].id]);
    assert.equal((await (await v2(`accounts/${youtube.account}/publications`)).json()).data.items[0].viewsChange7d, null);
    assert.deepEqual((await overview()).daily.at(-1), { date: '2026-12-19', views: null, clips: 0 });
    for (const item of [oldPolicy, oldRows]) {
        const page = await (await v2(`accounts/${item.account}/publications`)).json();
        assert.equal(page.data.items.length, 0);
    }
    for (const path of ['overview/fixture?days=7', 'channel/fixture', 'videos/fixture', 'growth/fixture', 'trends/fixture',
        'calendar/fixture?year=2026&month=12', 'best-time/fixture']) {
        const actual = await fetch(`${base}/api/analytics/${path}`);
        const baseline = await fetch(`${base}/baseline/analytics/${path}`);
        assert.equal(actual.status, 200, path);
        const actualBody = await actual.json(), baselineBody = await baseline.json();
        if (baselineBody.data?.generatedAt !== undefined) {
            assert.ok(Number.isFinite(Date.parse(actualBody.data.generatedAt)));
            delete actualBody.data.generatedAt;
            delete baselineBody.data.generatedAt;
        }
        assert.deepEqual(actualBody, baselineBody, path);
    }
    await query(`UPDATE analytics_v2.platform_accounts SET current_handle='fixture',identity_status='verified' WHERE id=$1`,
        [tiktok.account]);
    await query(`UPDATE analytics_v2.account_observations SET audience_count=1234,likes_count=5678,publications_count=99,
        metric_status='{"audience_count":"exact","likes_count":"exact","publications_count":"exact","views_count":"not_returned"}'
        WHERE account_id=$1`, [tiktok.account]);
    const nextDay = new Date('2026-12-20T07:00:00Z');
    const report = await createStagingCollectorReader(query, workspaceId, nextDay).tiktokOverview('fixture', 7);
    assert.equal(report?.profile.followers, 1234);
    assert.equal(report?.profile.likes, 5678);
    assert.equal(report?.profile.videoCount, 99);
    assert.equal(report?.daily.at(-1)?.followersTotal, 1234);
    assert.equal(report?.daily.at(-2)?.followersTotal, null);
    assert.equal(report?.daily.at(-1)?.followers, null);
    const expiredReport = await createStagingCollectorReader(query, workspaceId, new Date('2026-12-20T09:00:00Z')).tiktokOverview('fixture', 7);
    assert.notEqual(expiredReport?.profile.followers, 1234);
});

test('frontend collector proxy is opt-in and uses only its local reader and private token', async () => {
    const env = { NEXT_PUBLIC_DATA_MODE: 'staging-v2', STAGING_FRONTEND_ENABLED: 'true',
        STAGING_COLLECTOR_FRONTEND_ENABLED: 'true', STAGING_COLLECTOR_API_TOKEN: token };
    const calls: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.href);
        assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
        return url.pathname === '/health' ? Response.json({ status: 'OK', dataMode: 'staging-collectors', schedulerMode: 'off' })
            : Response.json({ apiVersion: 2, status: 'Success', data: { observations: [] } });
    };
    const path = ['collectors', 'accounts', workspaceId, 'publications', otherWorkspace, 'stats'];
    const request = new Request(`http://localhost:3013/api/staging/${path.join('/')}?days=7`);
    assert.equal((await handleStagingRequest(request, path, { env, fetch: fetcher })).status, 200);
    assert.deepEqual(calls, ['http://127.0.0.1:5013/health',
        `http://127.0.0.1:5013/api/v2/analytics/accounts/${workspaceId}/publications/${otherWorkspace}/stats?days=7`]);
    const overviewPath = ['collectors', 'accounts', workspaceId, 'overview'];
    assert.equal((await handleStagingRequest(new Request(`http://localhost:3013/api/staging/${overviewPath.join('/')}?days=30`),
        overviewPath, { env, fetch: fetcher })).status, 200);
    assert.equal(calls.at(-1), `http://127.0.0.1:5013/api/v2/analytics/accounts/${workspaceId}/overview?days=30`);
    const tiktokPath = ['collectors', 'tiktok-overview'];
    const tiktokRequest = new Request('http://localhost:3013/api/staging/collectors/tiktok-overview?days=30');
    const tiktokFetch: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/health') return fetcher(input, init);
        assert.equal(url.href, 'http://127.0.0.1:5013/api/analytics/overview/jjayallday?days=30');
        return Response.json({ status: 'Success', data: { period: {}, quality: {} } });
    };
    assert.equal((await handleStagingRequest(tiktokRequest, tiktokPath, { env, fetch: tiktokFetch })).status, 200);
    assert.equal((await handleStagingRequest(tiktokRequest, tiktokPath, { env, fetch: fetcher })).status, 503);
    const regularTikTokPath = ['analytics', 'overview', 'jjayallday'];
    const regularTikTok = await handleStagingRequest(new Request('http://localhost:3013/api/staging/analytics/overview/jjayallday?days=30'),
        regularTikTokPath, { env, fetch: tiktokFetch });
    assert.equal(regularTikTok.status, 200);
    assert.equal((await regularTikTok.json()).stagingLegacyTikTok, true);
    const noFetch: typeof fetch = async () => assert.fail('unexpected upstream call');
    assert.equal((await handleStagingRequest(request, path, { env: { ...env, STAGING_COLLECTOR_FRONTEND_ENABLED: 'false' }, fetch: noFetch })).status, 503);
    assert.equal((await handleStagingRequest(request, path, { env: { ...env, NEXT_PUBLIC_DATA_MODE: 'legacy' }, fetch: noFetch })).status, 503);
    assert.equal((await handleStagingRequest(request, path, { env: { ...env, STAGING_COLLECTOR_API_BASE_URL: 'http://example.org:5013/api' }, fetch: noFetch })).status, 503);
    assert.equal((await handleStagingRequest(request, ['analytics', 'collector-stats', 'demo'], { env, fetch: noFetch })).status, 503);
});
