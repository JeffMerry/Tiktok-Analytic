'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const {execFileSync} = require('node:child_process');
const {setTimeout: wait} = require('node:timers/promises');

const handle = '@jjayallday';
const channel = 'UCO-tPBsrgITlo9MrM2XjnnA';
const workspace = '5001cadc-208d-4b3c-a396-f0085164d4b8';
const account = '1c151d99-9b7e-47e0-966f-6db54c1cbc92';
const provider = 'youtube_data_api';
const source = 'youtube_data_api_public_daily';
const observation = 'youtube-data-api-daily';
const version = 'production-public-daily-v1';
const videoId = /^[A-Za-z0-9_-]{11}$/;
const timeZone = 'Asia/Bangkok';

function check(condition, code) {
    if (!condition) throw Object.assign(new Error(code), {code});
}

function readApiKey() {
    const file = path.join(process.env.HOME, '.config/youtube-analytics/youtube.env');
    check((fs.statSync(file).mode & 0o077) === 0, 'KEY_FILE_PERMISSIONS');
    const matches = fs.readFileSync(file,'utf8').split(/\r?\n/).flatMap(line => {
        const match = /^\s*(?:export\s+)?YOUTUBE_API_KEY\s*=\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))\s*$/.exec(line);
        return match ? [match[1] ?? match[2] ?? match[3]] : [];
    });
    check(matches.length === 1, 'KEY_FILE_FORMAT');
    return matches[0];
}

function apiReader(apiKey) {
    let requests = 0;
    async function read(endpoint, params) {
        const url = new URL('https://youtube.googleapis.com/youtube/v3/' + endpoint);
        url.search = new URLSearchParams(params);
        for (let attempt = 0; attempt < 2; attempt++) {
            requests++;
            let result;
            try {
                result = await fetch(url, { headers: {'x-goog-api-key':apiKey}, redirect:'error', signal:AbortSignal.timeout(10000) });
            } catch {
                if (attempt) check(false, 'YOUTUBE_NETWORK_ERROR');
                await wait(1000);
                continue;
            }
            if (result.ok) return result.json();
            if (result.status >= 500 && attempt === 0) {
                await result.body?.cancel().catch(() => {});
                await wait(1000);
                continue;
            }
            check(false, 'YOUTUBE_HTTP_' + result.status);
        }
    }
    return {read, requests:() => requests};
}

function normalize(item) {
    const counters = {};
    const quality = {shares_count:'unsupported',saves_count:'unsupported'};
    for (const metric of ['view','like','comment']) {
        const value = item.statistics?.[metric+'Count'];
        const field = metric+'s_count';
        check(value === undefined || (typeof value === 'string' && /^(?:0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n), 'INVALID_METRIC');
        counters[field] = value ?? null;
        quality[field] = value === undefined ? 'not_returned' : 'exact';
    }
    check(typeof item.snippet.title === 'string' && Number.isFinite(Date.parse(item.snippet.publishedAt)), 'INVALID_VIDEO_METADATA');
    return {id:item.id,title:item.snippet.title,published_at:item.snippet.publishedAt,...counters,quality,fetched_at:new Date().toISOString()};
}

async function collect(read, known) {
    const profile = await read('channels', {part:'contentDetails',forHandle:handle,fields:'items(id,contentDetails(relatedPlaylists(uploads)))'});
    const uploads = profile.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    check(profile.items?.length === 1 && profile.items[0].id === channel && /^UU[A-Za-z0-9_-]{22}$/.test(uploads), 'CHANNEL_MISMATCH');

    const ids = new Set(known);
    const tokens = new Set();
    let pageToken;
    do {
        check(tokens.size < 60 && !tokens.has(pageToken), 'PLAYLIST_LIMIT');
        tokens.add(pageToken);
        const page = await read('playlistItems', {part:'contentDetails',playlistId:uploads,maxResults:'50',
            fields:'nextPageToken,items(contentDetails(videoId))', ...(pageToken ? {pageToken} : {})});
        check(Array.isArray(page.items), 'INVALID_PLAYLIST');
        for (const item of page.items) {
            const id = item.contentDetails?.videoId;
            check(videoId.test(id ?? ''), 'INVALID_VIDEO_ID');
            ids.add(id);
        }
        pageToken = page.nextPageToken;
    } while (pageToken);
    check(ids.size > 0 && ids.size <= 3000, 'CATALOG_LIMIT');

    const all = [...ids];
    const rows = [];
    for (let offset=0; offset<all.length; offset+=50) {
        const batch = new Set(all.slice(offset,offset+50));
        const details = await read('videos', {part:'snippet,status,statistics',id:[...batch].join(','),
            fields:'items(id,snippet(channelId,title,publishedAt),status(privacyStatus),statistics(viewCount,likeCount,commentCount))'});
        check(Array.isArray(details.items), 'INVALID_VIDEO_RESULTS');
        for (const item of details.items) {
            check(batch.delete(item.id), 'UNEXPECTED_VIDEO_ID');
            if (item.snippet?.channelId === channel && item.status?.privacyStatus === 'public') rows.push(normalize(item));
        }
    }
    check(rows.length > 0, 'NO_PUBLIC_VIDEOS');
    return {rows,checked:ids.size};
}

async function binding(q) {
    const {rows:[scope]} = await q(
        "SELECT has_schema_privilege('anon','analytics_v2','USAGE') AS anon,"+
        " has_schema_privilege('authenticated','analytics_v2','USAGE') AS authenticated,"+
        " EXISTS(SELECT 1 FROM analytics_v2.workspace_members WHERE workspace_id=$1) AS member",
        [workspace]);
    check(!scope.anon && !scope.authenticated && !scope.member, 'SCOPE_NOT_PRIVATE');
    const {rows:[target]} = await q(
        "SELECT creator_id FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2 AND platform='youtube'"+
        " AND current_handle='jjayallday' AND identity_status='verified' AND external_account_id=$3",
        [workspace,account,channel]);
    check(target?.creator_id,'ACCOUNT_MISMATCH');
    return target.creator_id;
}

async function removeExpiredYouTubeData(q, currentVideoIds) {
    const purged = await q(
        'DELETE FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2 AND source_provider=$3'+
        " AND access_basis IN ($4,'youtube_data_api_public_canary') AND expires_at<=now()",[workspace,account,provider,source]);
    await q(
        "DELETE FROM analytics_v2.ingestion_runs r WHERE r.workspace_id=$1 AND r.account_id=$2 AND r.provider=$3"+
        " AND r.access_basis IN ($4,'youtube_data_api_public_canary') AND r.audit_expires_at<=now()"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.publication_observations o WHERE o.workspace_id=r.workspace_id AND o.ingestion_run_id=r.id)"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.account_observations o WHERE o.workspace_id=r.workspace_id AND o.ingestion_run_id=r.id)"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.account_sync_state s WHERE s.workspace_id=r.workspace_id AND s.active_run_id=r.id)"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.request_reservations m WHERE m.workspace_id=r.workspace_id AND m.run_id=r.id)",
        [workspace,account,provider,source]);
    await q(
        "DELETE FROM analytics_v2.publications p WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.platform='youtube'"+
        " AND p.source_provider=$3 AND p.access_basis=$4 AND p.metadata_expires_at<=now() AND NOT(p.external_publication_id=ANY($5::text[]))"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.publication_observations o WHERE o.workspace_id=p.workspace_id AND o.publication_id=p.id)"+
        " AND NOT EXISTS(SELECT 1 FROM analytics_v2.content_group_items c WHERE c.workspace_id=p.workspace_id AND c.publication_id=p.id)",
        [workspace,account,provider,source,currentVideoIds]);
    return purged.rowCount;
}

async function persist(q, catalog, requestCount) {
    await q('BEGIN');
    try {
        await q("SET LOCAL lock_timeout='3s'");
        await q('SELECT pg_advisory_xact_lock(72613141::bigint)');
        const creator = await binding(q);
        const {rows:[calendar]} = await q("SELECT (now() AT TIME ZONE $1)::date::text AS day",[timeZone]);
        const day = calendar.day;
        const parameters = [workspace,account,observation,day,provider,source];
        const aggregate = async () => (await q(
            "SELECT count(*)::int AS snapshots,count(DISTINCT publication_id)::int AS unique,count(views_count)::int AS views,"+
            " count(likes_count)::int AS likes,count(comments_count)::int AS comments"+
            " FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2 AND observation_key=$3"+
            " AND record_date=$4 AND source_provider=$5 AND access_basis=$6",parameters)).rows[0];
        const before=await aggregate();
        const ids=catalog.rows.map(row=>row.id);
        const {rows:[needed]} = await q(
            "SELECT count(*)::int AS count FROM unnest($7::text[]) AS wanted(id) WHERE NOT EXISTS"+
            " (SELECT 1 FROM analytics_v2.publications p JOIN analytics_v2.publication_observations o"+
            " ON o.workspace_id=p.workspace_id AND o.account_id=p.account_id AND o.publication_id=p.id"+
            " WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.platform='youtube' AND p.external_publication_id=wanted.id"+
            " AND o.observation_key=$3 AND o.record_date=$4 AND o.source_provider=$5 AND o.access_basis=$6)",[...parameters,ids]);
        assert.equal(before.snapshots,before.unique);

        const expiredSnapshotsRemoved = await removeExpiredYouTubeData(q, ids);
        if (!needed.count) {
            await q('COMMIT');
            return {day,newClips:0,newSnapshots:0,expiredSnapshotsRemoved,...before};
        }

        await q(
            "INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference)"+
            " VALUES($1,$2,$3,'[\"sync\"]',29,now(),now(),'Operator-approved public daily collection, private Supabase storage')"+
            " ON CONFLICT(provider,access_basis,policy_version) DO NOTHING",[provider,source,version]);
        const {rows:[policy]}=await q(
            "SELECT id FROM analytics_v2.source_policy_versions WHERE provider=$1 AND access_basis=$2 AND policy_version=$3"+
            " AND retention_days=29 AND allowed_operations ? 'sync' AND (expires_at IS NULL OR expires_at>now())",[provider,source,version]);
        check(policy?.id,'POLICY_MISSING');
        const payload = JSON.stringify(catalog.rows);
        const newClips = await q(
            "INSERT INTO analytics_v2.publications(workspace_id,creator_id,account_id,platform,external_publication_id,title,published_at,"+
            " canonical_url,availability,last_seen_at,metadata_fetched_at,metadata_expires_at,source_provider,source_api_version,access_basis,policy_version)"+
            " SELECT $1,$2,$3,'youtube',x.id,x.title,x.published_at,'https://www.youtube.com/watch?v='||x.id,'available',x.fetched_at,x.fetched_at,"+
            " x.fetched_at+interval '29 days',$5,'v3',$6,$7 FROM jsonb_to_recordset($4::jsonb) AS x(id text,title text,published_at timestamptz,fetched_at timestamptz)"+
            " ON CONFLICT(workspace_id,platform,external_publication_id) DO NOTHING",
            [workspace,creator,account,payload,provider,source,policy.id]);
        await q(
            "UPDATE analytics_v2.publications p SET title=x.title,published_at=x.published_at,metadata_fetched_at=x.fetched_at,"+
            " metadata_expires_at=x.fetched_at+interval '29 days',last_seen_at=x.fetched_at,availability='available'"+
            " FROM jsonb_to_recordset($3::jsonb) AS x(id text,title text,published_at timestamptz,fetched_at timestamptz)"+
            " WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.platform='youtube' AND p.external_publication_id=x.id"+
            " AND p.source_provider=$4 AND p.access_basis=$5",[workspace,account,payload,provider,source]);
        const {rows:[run]} = await q(
            "INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,status,finished_at,"+
            " request_count,succeeded_count,videos_processed,policy_version,access_basis,audit_expires_at)"+
            " VALUES($1,$2,$3,$4,'sync','success',now(),$5,$6,$6,$7,$4,now()+interval '29 days') RETURNING id",
            [workspace,account,provider,source,requestCount,needed.count,policy.id]);
        const added = await q(
            "INSERT INTO analytics_v2.publication_observations(workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,"+
            " observed_at,fetched_at,record_date,observation_time_basis,source_provider,source_api_version,access_basis,policy_version,expires_at,"+
            " views_count,likes_count,comments_count,metric_status)"+
            " SELECT $1,$2,p.id,$7,'sync',$3::text,x.fetched_at,x.fetched_at,$4,'fetched_at',$5,'v3',$6,$8,x.fetched_at+interval '29 days',"+
            " x.views_count,x.likes_count,x.comments_count,x.quality FROM jsonb_to_recordset($9::jsonb) AS"+
            " x(id text,fetched_at timestamptz,views_count bigint,likes_count bigint,comments_count bigint,quality jsonb)"+
            " JOIN analytics_v2.publications p ON p.workspace_id=$1 AND p.account_id=$2 AND p.platform='youtube' AND p.external_publication_id=x.id"+
            " WHERE NOT EXISTS(SELECT 1 FROM analytics_v2.publication_observations o WHERE o.workspace_id=$1 AND o.account_id=$2"+
            " AND o.publication_id=p.id AND o.observation_key=$3 AND o.record_date=$4 AND o.source_provider=$5 AND o.access_basis=$6)",
            [...parameters,run.id,policy.id,payload]);
        assert.equal(added.rowCount,needed.count);
        const after=await aggregate();
        assert.equal(after.snapshots,before.snapshots+added.rowCount);
        assert.equal(after.snapshots,after.unique);
        await q('COMMIT');
        return {day,newClips:newClips.rowCount,newSnapshots:added.rowCount,expiredSnapshotsRemoved,...after};
    } catch (error) {
        await q('ROLLBACK').catch(()=>{});
        throw error;
    }
}

async function main() {
    const verified = process.env.YOUTUBE_DB_VERIFICATION_DIR;
    check(path.isAbsolute(verified??''),'VERIFICATION_DIR_MISSING');
    const expected=JSON.parse(fs.readFileSync(path.join(verified,'schema-only-approval.json'),'utf8')).target;
    const active=JSON.parse(execFileSync('pm2',['jlist'],{encoding:'utf8'}))
        .find(app=>app.name==='tiktok-analytics' && app.pm2_env.status==='online');
    check(active,'LIVE_APP_MISSING');
    const env=active.pm2_env;
    const url=new URL(env.DATABASE_URL ?? env.env?.DATABASE_URL);
    check(/^postgres(ql)?:$/.test(url.protocol) && /(^|\.)(supabase\.co|pooler\.supabase\.com)$/.test(url.hostname),'UNEXPECTED_DB_HOST');
    assert.equal(url.hostname,expected.host);
    assert.equal(Number(url.port||5432),expected.port);
    assert.equal(decodeURIComponent(url.pathname.slice(1)),expected.database);
    const {Client}=createRequire(path.join(env.pm_cwd,'package.json'))('pg');
    const conn=new Client({
        host:url.hostname,port:expected.port,database:expected.database,user:decodeURIComponent(url.username),
        password:decodeURIComponent(url.password),ssl:{ca:fs.readFileSync(path.join(verified,'supabase-ca.crt')),rejectUnauthorized:true,servername:url.hostname},
        connectionTimeoutMillis:8000,statement_timeout:15000,
    });
    await conn.connect();
    try {
        assert.equal(conn.connection.stream.authorized,true);
        const q=conn.query.bind(conn);
        const {rows:[target]}=await q(
            "SELECT current_database() AS database,(SELECT system_identifier::text FROM pg_control_system()) AS instance,"+
            " EXISTS(SELECT 1 FROM public.app_schema_migrations WHERE version='20261220000000_collector_snapshots.sql') AS migrated");
        assert.deepEqual(target,{database:expected.database,instance:expected.instanceIdentity,migrated:true});
        await binding(q);
        const {rows} = await q(
            "SELECT external_publication_id AS id FROM analytics_v2.publications WHERE workspace_id=$1 AND account_id=$2 AND platform='youtube'",
            [workspace,account]);
        const api=apiReader(readApiKey());
        const catalog=await collect(api.read,rows.map(row=>row.id));
        const result=await persist(q,catalog,api.requests());
        console.log(JSON.stringify({status:'success',at:new Date().toISOString(),checked:catalog.checked,public:catalog.rows.length,requests:api.requests(),...result}));
    } finally { await conn.end(); }
}

module.exports={collect,persist};
if(require.main===module)main().catch(error=>{
    console.error(JSON.stringify({status:'failed',at:new Date().toISOString(),error:/^[A-Z0-9_]{1,80}$/.test(error?.code??'')?error.code:'YOUTUBE_DAILY_FAILED'}));
    process.exitCode=1;
});
