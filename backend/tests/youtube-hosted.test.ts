import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { QueryResultRow } from 'pg';
import type { DatabaseQuery } from '../src/config/db';
import { createHostedYouTubeApi } from '../src/youtubeService';
import { hostedAccessBasis, readHostedYouTubeConfig, verifyHostedYouTubeTarget } from '../src/collectors/youtubeHosted';
import { StagingCollection } from '../src/collectors/stagingCollection';
import { createStagingScheduler } from '../src/collectors/stagingScheduler';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import { CollectorError } from '../src/collectors/types';
import { isHostedYouTubePreview, readHostedYouTube } from '../../frontend/lib/youtube-preview';
import { createFixture } from './helpers/multiplatformFixture';

const uuid = (suffix: number) => `e0000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
const workspaceId = uuid(1), accountId = uuid(2), otherAccount = uuid(3), targetId = uuid(4);
const token = 'hosted-youtube-preview-fixture-token-1234567890';
const env = {
    YOUTUBE_SERVICE_MODE: 'hosted-staging', YOUTUBE_TARGET_ID: targetId,
    YOUTUBE_READER_DATABASE_URL: 'postgresql://youtube_preview_reader:fixture@youtube-db.unit.example/youtube_staging_fixture',
    YOUTUBE_WORKER_DATABASE_URL: 'postgresql://youtube_preview_worker:fixture@youtube-db.unit.example/youtube_staging_fixture',
    YOUTUBE_PREVIEW_API_TOKEN: token,
};

test('hosted YouTube fails closed on production mode, the wrong database, role changes and TLS overrides', async () => {
    const config = readHostedYouTubeConfig(env, 'reader');
    assert.equal(config.pg.ssl.rejectUnauthorized, true);
    assert.throws(() => readHostedYouTubeConfig({ ...env, YOUTUBE_SERVICE_MODE: 'production' }, 'reader'));
    assert.throws(() => readHostedYouTubeConfig({ ...env, YOUTUBE_READER_DATABASE_URL: env.YOUTUBE_READER_DATABASE_URL.replace('youtube_staging_fixture', 'postgres') }, 'reader'));
    assert.throws(() => readHostedYouTubeConfig({ ...env, YOUTUBE_READER_DATABASE_URL: env.YOUTUBE_WORKER_DATABASE_URL }, 'reader'));
    assert.throws(() => readHostedYouTubeConfig({ ...env, YOUTUBE_READER_DATABASE_URL: env.YOUTUBE_READER_DATABASE_URL + '?sslmode=disable' }, 'reader'));
    let calls = 0;
    const query: DatabaseQuery = async () => { calls++; return { rows: [] }; };
    await assert.rejects(verifyHostedYouTubeTarget(query, config), /DATABASE_MISMATCH/);
    assert.equal(calls, 1);
});

test('hosted collector records and deduplicates a scoped YouTube account, and the authenticated API serves its stats', async t => {
    const { pg, query } = await createFixture();
    t.after(() => pg.close());
    const sql = await readFile(path.join(__dirname, '../staging/youtube-hosted-target.sql'), 'utf8');
    await assert.rejects(query(sql), /dedicated YouTube staging database/);
    // PGlite has a fixed database name. Apply the schema after exercising the name gate.
    await query(sql.slice(sql.indexOf('ALTER TABLE')));
    await query('INSERT INTO analytics_v2.workspaces(id,name) VALUES ($1,$2)', [workspaceId, 'YouTube fixture']);
    const { rows: [creator] } = await query('INSERT INTO analytics_v2.creators(workspace_id,display_name) VALUES($1,$2) RETURNING id',
        [workspaceId, 'fixture']);
    await query(`INSERT INTO analytics_v2.platform_accounts(id,workspace_id,creator_id,platform,current_handle,external_account_id,identity_status)
        VALUES($1,$3,$4,'youtube','jawed','UC4QobU6STFB0P71PMvOGN5A','verified'),($2,$3,$4,'tiktok','fixture',NULL,'handle_only')`,
    [accountId, otherAccount, workspaceId, creator.id]);
    const { rows: [policy] } = await query(`INSERT INTO analytics_v2.source_policy_versions
        (provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference,expires_at)
        VALUES('yt_dlp',$1,'fixture','["sync","display"]',8,now()-interval '1 hour',now(),'test',now()+interval '9 days') RETURNING id`, [hostedAccessBasis]);
    await query(`INSERT INTO analytics_v2.youtube_hosted_target(environment,target_id,workspace_id,account_id,policy_id)
        VALUES('hosted-staging',$1,$2,$3,$4)`, [targetId, workspaceId, accountId, policy.id]);
    const config = readHostedYouTubeConfig(env, 'worker');
    const identity = {
        database: config.database, username: config.pg.user, tls: true, elevated: false,
    };
    const tlsFixtureQuery: DatabaseQuery = async <T extends QueryResultRow>(statement: string, params?: unknown[]) =>
        statement.includes('pg_stat_ssl') ? { rows: [identity as unknown as T] } : query<T>(statement, params);
    const binding = await verifyHostedYouTubeTarget(tlsFixtureQuery, config);
    assert.equal(binding.accountId, accountId);
    await assert.rejects(verifyHostedYouTubeTarget(tlsFixtureQuery, { ...config, targetId: uuid(7) }), /BINDING_NOT_APPROVED/);
    const collector = new YouTubeCollector(async (_url, request) => 'listLimit' in request
        ? { id: 'UC4QobU6STFB0P71PMvOGN5A', channel_follower_count: 340000, entries: [{ id: 'jNQXAC9IVRw' }] }
        : { id: 'jNQXAC9IVRw', channel_id: 'UC4QobU6STFB0P71PMvOGN5A', view_count: 101, like_count: 10, upload_date: '20050423' });
    const collection = new StagingCollection(query, binding, { collector, policyId: policy.id }, undefined, true, hostedAccessBasis);
    const scheduler = createStagingScheduler(query, [{ binding, collection }]);
    const first = (await scheduler.runNow()).accounts[0];
    const repeat = (await scheduler.runNow()).accounts[0];
    assert.equal(first.error, null);
    assert.equal(first.daily?.videoObservations, 1);
    assert.equal(first.daily?.accountObservations, 1);
    assert.equal(repeat.daily?.videoObservations, 0);
    assert.equal(repeat.daily?.accountObservations, 0);
    await scheduler.stop();

    const app = createHostedYouTubeApi({ workspaceId, hostedAccountId: accountId, token, read: work => work(query) });
    const server = app.listen(0, '127.0.0.1');
    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Authorization: `Bearer ${token}` };
    assert.equal((await fetch(base + '/api/v2/analytics/accounts')).status, 401);
    const accounts = await (await fetch(base + '/api/v2/analytics/accounts', { headers })).json();
    assert.deepEqual(accounts.data.accounts.map((account: { id: string }) => account.id), [accountId]);
    assert.equal(accounts.data.accounts[0].latest.metrics.audience.value, '340000');
    const overview = await (await fetch(base + `/api/v2/analytics/accounts/${accountId}/overview`, { headers })).json();
    assert.equal(overview.data.latestViews, '101');
    assert.equal((await fetch(base + `/api/v2/analytics/accounts/${otherAccount}/publications`, { headers })).status, 404);
    assert.equal((await fetch(base + '/api/analytics/overview/fixture', { headers })).status, 404);
});

test('hosted discovery includes Shorts within the clip budget and halts on verification failure', async () => {
    const channelId = 'UC4QobU6STFB0P71PMvOGN5A';
    const paths: string[] = [];
    const collector = new YouTubeCollector(async url => {
        paths.push(url);
        return { id: channelId, entries: url.endsWith('/videos') ? [{ id: 'jNQXAC9IVRw' }, { id: 'anotherId02' }]
            : [{ id: 'anotherId01' }, { id: 'jNQXAC9IVRw' }] };
    }, true);
    assert.deepEqual((await collector.discoverVideos('jawed', 2)).videos.map(video => video.externalVideoId),
        ['jNQXAC9IVRw', 'anotherId01']);
    assert.deepEqual(paths.map(url => url.split('/').at(-1)), ['videos', 'shorts']);
    let attempts = 0;
    const blocked = new YouTubeCollector(async () => { attempts++; throw new CollectorError('ACCESS_DENIED'); }, true);
    await assert.rejects(blocked.discoverVideos('jawed', 2), { code: 'ACCESS_DENIED' });
    assert.equal(attempts, 1);
});

test('Vercel preview transport is server-bound, Preview-only and uses private HTTPS authorization', async () => {
    const preview = {
        VERCEL_ENV: 'preview', VERCEL_URL: 'youtube-staging-unit.vercel.app', YOUTUBE_HOSTED_PREVIEW_ENABLED: 'true',
        YOUTUBE_PREVIEW_API_ORIGIN: 'https://youtube-staging.unit.example', YOUTUBE_PREVIEW_API_TOKEN: token,
    };
    assert.equal(isHostedYouTubePreview(preview.VERCEL_URL, preview), true);
    assert.equal(isHostedYouTubePreview('another.vercel.app', preview), false);
    assert.equal(isHostedYouTubePreview(preview.VERCEL_URL, { ...preview, VERCEL_ENV: 'production' }), false);
    let calls = 0;
    const transport: typeof fetch = async (url, init) => {
        calls++;
        assert.equal(String(url), 'https://youtube-staging.unit.example/api/v2/analytics/accounts?platform=youtube');
        assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
        assert.equal(init?.redirect, 'error');
        return Response.json({ apiVersion: 2, status: 'Success', data: { accounts: [] } });
    };
    await assert.rejects(readHostedYouTube(['accounts'], undefined, { ...preview, VERCEL_ENV: 'production' }, transport));
    await assert.rejects(readHostedYouTube(['accounts'], undefined, { ...preview, YOUTUBE_PREVIEW_API_ORIGIN: 'http://127.0.0.1' }, transport));
    assert.equal(calls, 0);
    const data = await readHostedYouTube(['accounts'], { platform: 'youtube' }, preview, transport);
    assert.deepEqual(data.data.accounts, []);
});
