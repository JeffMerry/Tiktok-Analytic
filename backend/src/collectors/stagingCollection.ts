import type { DatabaseQuery } from '../config/db';
import { setTimeout as wait } from 'node:timers/promises';
import { transaction } from '../multiplatform/tiktokWriter';
import { CollectorError, STAGING_VIEWS_COMPARISON_DAYS, type AccountMetadata, type Collector, type Platform, type VideoDetails, type VideoDiscovery } from './types';

type Provider = 'yt_dlp' | 'tiktok_rapidapi';
export type StageSource = { collector: Collector; policyId: string; version?: string };
export type StageBinding = { workspaceId: string; accountId: string; platform: Platform; handle: string };
type Target = { id: string; external_publication_id: string };
type Job = 'discovery' | 'daily' | 'old-videos' | 'audience';
type ArchiveWork = { catalog: VideoDiscovery } | { videoIds: string[] };
type Run = { id: string; provider: Provider; policyId: string; accessBasis: string; version: string | null; succeeded: number; failed: number; error: string | null };
const lockKey = 72613136;
const daily = 'collector-daily';
const missing = 'not_returned';
const busyConnections = new WeakSet<DatabaseQuery>();

export class StagingCollection {
    constructor(private readonly query: DatabaseQuery, private readonly binding: StageBinding,
        private readonly primary: StageSource, private readonly fallback?: StageSource,
        private readonly splitVideoRefresh = false,
        private readonly accessBasis: 'local_staging' | 'youtube_hosted_staging' = 'local_staging') {
        if (accessBasis === 'youtube_hosted_staging' && (binding.platform !== 'youtube' || fallback)) {
            throw new Error('Hosted collector supports YouTube only');
        }
    }

    run(job: Job, limit: number, scheduledFor?: Date) {
        if (job === 'old-videos' && (this.binding.platform !== 'youtube' || !this.splitVideoRefresh || !scheduledFor)) {
            throw new Error('Old-video rotation requires a scheduled YouTube staging binding');
        }
        if (job === 'audience' && (this.binding.platform !== 'youtube' || !scheduledFor)) {
            throw new Error('Audience refresh requires a scheduled YouTube staging binding');
        }
        return this.execute(job, limit, scheduledFor);
    }

    runBackfill(work: ArchiveWork) {
        if (this.binding.platform !== 'youtube') throw new Error('Archive backfill requires a YouTube account');
        return 'catalog' in work ? this.execute('discovery', 1, undefined, work)
            : this.execute('daily', work.videoIds.length, undefined, work);
    }

    private async execute(job: Job, limit: number, scheduledFor?: Date, archive?: ArchiveWork) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new RangeError('Staging limit must be 1–10');
        if (scheduledFor && !Number.isFinite(scheduledFor.valueOf())) throw new RangeError('Invalid staging schedule time');
        const query = this.query, { workspaceId, accountId, platform, handle } = this.binding;
        const scope = [workspaceId, accountId];
        if (busyConnections.has(query)) throw new CollectorError('PROCESS_BUSY');
        busyConnections.add(query);
        let acquired = false;
        const runs = new Map<Provider, Run>();
        const report = { job, platform, handle, recordDate: '', discovered: 0, accountObservations: 0, videoObservations: 0,
            attemptedVideos: 0, unavailableVideos: 0,
            skipped: null as 'DISCOVERY_COMPLETE' | 'OLD_VIDEOS_COMPLETE' | 'ACCOUNT_BLOCKED' | null, error: null as string | null };
        const rotation = job === 'old-videos';
        const code = (error: unknown) => error instanceof CollectorError ? error.code : 'STORAGE_ERROR';
        try {
            const locked = await query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1::bigint) acquired', [lockKey]);
            acquired = locked.rows[0]?.acquired === true;
            if (!acquired) throw new CollectorError('PROCESS_BUSY');
            const bound = await query<{ record_date: string }>(`SELECT (COALESCE($5::timestamptz,clock_timestamp()) AT TIME ZONE w.timezone)::date::text AS record_date
                FROM analytics_v2.platform_accounts a JOIN analytics_v2.workspaces w ON w.id=a.workspace_id
                WHERE a.workspace_id=$1 AND a.id=$2 AND a.platform=$3 AND a.current_handle=$4
                AND NOT EXISTS (SELECT 1 FROM analytics_v2.legacy_mappings l WHERE l.workspace_id=$1 AND l.entity='channels' AND l.target_id=a.id)
                AND NOT EXISTS (SELECT 1 FROM analytics_v2.writer_ownership o WHERE o.workspace_id=$1 AND o.account_id=$2)`,
                [...scope, platform, handle, scheduledFor ?? null]);
            if (!bound.rows[0]) throw new Error('Collector requires a standalone staging account');
            report.recordDate = bound.rows[0].record_date;
            if (scheduledFor || archive) {
                const result = await query<{ discovered_at: Date | null; old_videos_completed_at: Date | null; blocked_code: string | null }>(
                    `SELECT discovered_at,old_videos_completed_at,blocked_code FROM analytics_v2.collector_schedule_days
                    WHERE workspace_id=$1 AND account_id=$2
                    AND (record_date=$3 OR (record_date<$3 AND blocked_code='ACCESS_DENIED'))
                    ORDER BY (blocked_code='ACCESS_DENIED') DESC NULLS LAST,record_date DESC LIMIT 1`, [...scope, report.recordDate]);
                const progress = result.rows[0];
                if (progress?.blocked_code) {
                    return { ...report, skipped: 'ACCOUNT_BLOCKED' as const, error: progress.blocked_code, sources: [] };
                }
                if (scheduledFor && job === 'discovery' && progress?.discovered_at) {
                    return { ...report, skipped: 'DISCOVERY_COMPLETE' as const, sources: [] };
                }
                if (rotation && progress?.old_videos_completed_at) {
                    return { ...report, skipped: 'OLD_VIDEOS_COMPLETE' as const, sources: [] };
                }
            }
            let fallbackRequests = 0;

            const withSource = async <T>(provider: Provider, source: StageSource, call: (collector: Collector) => Promise<T>) => {
                let run = runs.get(provider);
                if (!run) {
                    const result = await query<{ id: string; access_basis: string }>(`INSERT INTO analytics_v2.ingestion_runs
                        (workspace_id,account_id,provider,mode,source,policy_version,access_basis,audit_expires_at)
                        SELECT $1,$2,p.provider,$6,$3,p.id,p.access_basis,
                            LEAST(clock_timestamp()+make_interval(days=>p.retention_days),p.expires_at)
                        FROM analytics_v2.source_policy_versions p WHERE p.id=$4 AND p.provider=$5
                        AND p.access_basis=$7 AND p.allowed_operations ? 'sync'
                        AND p.effective_at<=clock_timestamp() AND p.expires_at>clock_timestamp()
                        RETURNING id,access_basis`, [...scope, `collector-stage-${archive ? 'backfill-' : ''}${job}`,
                        source.policyId, provider, archive ? 'backfill' : 'sync', this.accessBasis]);
                    const row = result.rows[0];
                    if (!row) throw new Error('Staging source policy does not permit collection');
                    run = { id: row.id, provider, policyId: source.policyId, accessBasis: row.access_basis,
                        version: source.version ?? null, succeeded: 0, failed: 0, error: null };
                    runs.set(provider, run);
                }
                const counted = await query(`UPDATE analytics_v2.ingestion_runs r SET request_count=request_count+1
                    FROM analytics_v2.source_policy_versions p WHERE r.id=$1 AND p.id=r.policy_version
                    AND p.expires_at>clock_timestamp() RETURNING r.id`, [run.id]);
                if (!counted.rows.length) throw new Error('Staging source policy expired');
                try { return { data: await call(source.collector), run }; }
                catch (error) { run.failed++; run.error = code(error); throw error; }
            };
            const collect = async <T>(call: (collector: Collector) => Promise<T>) => {
                try { return await withSource('yt_dlp', this.primary, call); }
                catch (error) {
                    if (!(error instanceof CollectorError) || !['NETWORK_ERROR', 'PROCESS_TIMEOUT'].includes(error.code)) throw error;
                    if (this.fallback && platform === 'tiktok' && fallbackRequests < 2) {
                        fallbackRequests++;
                        return withSource('tiktok_rapidapi', this.fallback, call);
                    }
                    await wait(750);
                    return withSource('yt_dlp', this.primary, call);
                }
            };
            const collectAccount = async () => {
                const readAccount = (collector: Collector) => collector.getAccount(handle);
                const result = await collect(readAccount);
                if (result.run.provider !== 'yt_dlp' || result.data.audience.value !== null ||
                    !this.fallback || platform !== 'tiktok' || fallbackRequests >= 2) return result;
                fallbackRequests++;
                result.run.succeeded++;
                return withSource('tiktok_rapidapi', this.fallback, readAccount);
            };

            if (job === 'audience') {
                const existing = await query(`SELECT 1 FROM analytics_v2.account_observations
                    WHERE workspace_id=$1 AND account_id=$2 AND record_date=$3 AND observation_key=$4 AND audience_count IS NOT NULL`,
                [...scope, report.recordDate, daily]);
                if (!existing.rows.length) {
                    const { data, run } = await collectAccount();
                    if (data.audience.value !== null) report.accountObservations = await this.saveAccount(data, run, report.recordDate, true);
                    run.succeeded++;
                }
            } else if (job === 'discovery') {
                const { data, run } = await collect(collector => archive && 'catalog' in archive
                    ? Promise.resolve(archive.catalog) : collector.discoverVideos(handle, limit));
                report.discovered = await this.saveDiscovery(data, run, scheduledFor ? report.recordDate : undefined);
                run.succeeded++;
            } else {
                const params = [...scope, report.recordDate, daily];
                const missingProfile = !archive && !rotation && !(await query(`SELECT 1 FROM analytics_v2.account_observations
                    WHERE workspace_id=$1 AND account_id=$2 AND record_date=$3 AND observation_key=$4`, params)).rows.length;
                if (missingProfile) {
                    const { data, run } = await collectAccount();
                    report.accountObservations = await this.saveAccount(data, run, report.recordDate);
                    run.succeeded++;
                }
                const targets = rotation ? await this.oldTargets(report.recordDate, limit) : await query<Target>(`SELECT p.id,p.external_publication_id FROM analytics_v2.publications p
                    LEFT JOIN LATERAL (SELECT MAX(o.record_date) AS latest FROM analytics_v2.publication_observations o
                       WHERE o.workspace_id=p.workspace_id AND o.publication_id=p.id AND o.observation_key=$4) history ON true
                    WHERE p.workspace_id=$1 AND p.account_id=$2 AND (history.latest IS NULL OR history.latest<$3)
                    AND ($6::text[] IS NULL OR p.external_publication_id=ANY($6))
                    AND (NOT $7::boolean OR COALESCE(p.published_date,(p.published_at AT TIME ZONE 'Asia/Bangkok')::date,$3::date)
                        > $3::date-$8::int)
                    ORDER BY history.latest NULLS FIRST,p.created_at,p.id LIMIT $5`,
                    [...params, limit, archive && 'videoIds' in archive ? archive.videoIds : null,
                        this.splitVideoRefresh && !archive, STAGING_VIEWS_COMPARISON_DAYS]);
                for (const target of targets.rows) {
                    report.attemptedVideos++;
                    try {
                        const { data, run } = await collect(collector => collector.getVideoDetails(handle, target.external_publication_id));
                        report.videoObservations += await this.saveVideo(target, data, run, report.recordDate);
                        run.succeeded++;
                    } catch (error) {
                        if (!rotation || code(error) !== 'UNAVAILABLE') throw error;
                        await query(`UPDATE analytics_v2.publications SET availability='unavailable'
                            WHERE workspace_id=$1 AND account_id=$2 AND id=$3`, [...scope, target.id]);
                        report.unavailableVideos++;
                    }
                }
                if (rotation) {
                    await query(`INSERT INTO analytics_v2.collector_schedule_days(workspace_id,account_id,record_date,old_videos_completed_at)
                        VALUES($1,$2,$3,now()) ON CONFLICT(workspace_id,account_id,record_date)
                        DO UPDATE SET old_videos_completed_at=EXCLUDED.old_videos_completed_at`, [...scope, report.recordDate]);
                }
            }
        } catch (error) {
            report.error = code(error);
            if ((scheduledFor || archive) && report.recordDate && ['ACCESS_DENIED', 'RATE_LIMIT'].includes(report.error)) {
                await query(`INSERT INTO analytics_v2.collector_schedule_days(workspace_id,account_id,record_date,blocked_code)
                    VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,account_id,record_date) DO UPDATE SET blocked_code=EXCLUDED.blocked_code`,
                    [...scope, report.recordDate, report.error]);
            }
        } finally {
            try {
                for (const run of runs.values()) {
                    const error = run.error ?? report.error;
                    const status = error ? (run.succeeded ? 'partial' : 'failed') : 'success';
                    await query(`UPDATE analytics_v2.ingestion_runs SET status=$2,finished_at=clock_timestamp(),
                        succeeded_count=$3,failed_count=$4,error_code=$5 WHERE id=$1`,
                        [run.id, status, run.succeeded, run.failed, error]);
                }
            } finally {
                try { if (acquired) await query('SELECT pg_advisory_unlock($1::bigint)', [lockKey]); }
                finally { busyConnections.delete(query); }
            }
        }
        return { ...report, sources: [...runs.values()].map(({ provider, succeeded, failed, error }) => ({ provider, succeeded, failed, error })) };
    }

    private oldTargets(date: string, limit: number) {
        const { workspaceId, accountId } = this.binding;
        return this.query<Target>(`WITH budget AS (
            SELECT GREATEST($5::int-count(*)::int,0) AS remaining
            FROM analytics_v2.publication_observations o JOIN analytics_v2.ingestion_runs r ON r.id=o.ingestion_run_id
            WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.record_date=$3::date
                AND o.observation_key=$4 AND r.source='collector-stage-old-videos'
        ), candidates AS (
            SELECT p.id,p.external_publication_id,p.created_at,history.latest,
                CASE WHEN history.has_yesterday AND (SELECT remaining FROM budget)>=3 THEN 1
                    WHEN history.has_baseline THEN 2 ELSE 3 END AS priority
            FROM analytics_v2.publications p
            LEFT JOIN LATERAL (
                SELECT MAX(o.record_date) AS latest, BOOL_OR(o.record_date=$3::date-$6::int
                    AND o.expires_at>clock_timestamp() AND o.views_count IS NOT NULL
                    AND o.source_provider='yt_dlp' AND policy.expires_at>clock_timestamp()) AS has_baseline,
                    BOOL_OR(o.record_date=$3::date-1 AND r.source='collector-stage-old-videos'
                        AND o.expires_at>clock_timestamp() AND o.views_count IS NOT NULL
                        AND o.source_provider='yt_dlp' AND policy.expires_at>clock_timestamp()) AS has_yesterday
                FROM analytics_v2.publication_observations o JOIN analytics_v2.source_policy_versions policy ON policy.id=o.policy_version
                JOIN analytics_v2.ingestion_runs r ON r.id=o.ingestion_run_id
                WHERE o.workspace_id=p.workspace_id AND o.publication_id=p.id AND o.observation_key=$4
            ) history ON true
            WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.availability<>'unavailable'
                AND COALESCE(p.published_date,(p.published_at AT TIME ZONE 'Asia/Bangkok')::date)<=$3::date-$6::int
                AND (history.latest IS NULL OR history.latest<$3::date)
        ), ranked AS (
            SELECT *,ROW_NUMBER() OVER(PARTITION BY priority ORDER BY latest NULLS FIRST,created_at,id) AS rank
            FROM candidates
        )
        SELECT id,external_publication_id FROM ranked
        ORDER BY CASE WHEN priority=1 AND rank<=GREATEST((SELECT remaining FROM budget)/5,1) THEN 1
                      WHEN priority=2 AND rank<=GREATEST((SELECT remaining FROM budget)/3,1) THEN 2
                      ELSE 3 END,
            latest NULLS FIRST,created_at,id LIMIT (SELECT remaining FROM budget)`,
        [workspaceId, accountId, date, daily, limit, STAGING_VIEWS_COMPARISON_DAYS]);
    }

    private async adopt(data: AccountMetadata) {
        const { workspaceId, accountId, platform, handle } = this.binding;
        if (data.platform !== platform || data.handle.toLowerCase() !== handle.toLowerCase()) {
            throw new CollectorError('UNEXPECTED_METADATA');
        }
        const result = await this.query<{ creator_id: string }>(`UPDATE analytics_v2.platform_accounts SET
            external_account_id=COALESCE(external_account_id,$3), identity_status=CASE WHEN
            COALESCE(external_account_id,$3) IS NULL THEN 'handle_only' ELSE 'verified' END
            WHERE workspace_id=$1 AND id=$2 AND ($3::text IS NULL OR external_account_id IS NULL OR external_account_id=$3)
            RETURNING creator_id`, [workspaceId, accountId, data.externalAccountId]);
        if (!result.rows[0]) throw new CollectorError('UNEXPECTED_METADATA');
        return result.rows[0].creator_id;
    }

    private async saveDiscovery(data: Awaited<ReturnType<Collector['discoverVideos']>>, run: Run, scheduledDate?: string) {
        const { workspaceId, accountId, platform } = this.binding;
        return transaction(this.query, async () => {
            const creatorId = await this.adopt(data.account);
            let added = 0;
            for (const id of new Set(data.videos.map(video => {
                if (video.platform !== platform) throw new CollectorError('UNEXPECTED_METADATA');
                return video.externalVideoId;
            }))) {
                const result = await this.query(`INSERT INTO analytics_v2.publications
                    (workspace_id,account_id,creator_id,platform,external_publication_id,source_provider,access_basis,policy_version,last_seen_at)
                    SELECT $1,$2,$3,$4,$5,p.provider,p.access_basis,p.id,clock_timestamp()
                    FROM analytics_v2.source_policy_versions p WHERE p.id=$6 AND p.expires_at>clock_timestamp()
                    ON CONFLICT(workspace_id,platform,external_publication_id) DO NOTHING RETURNING id`,
                    [workspaceId, accountId, creatorId, platform, id, run.policyId]);
                if (result.rows.length) added++;
                else if (!(await this.query(`SELECT 1 FROM analytics_v2.publications WHERE workspace_id=$1 AND account_id=$2
                    AND platform=$3 AND external_publication_id=$4`, [workspaceId, accountId, platform, id])).rows.length) {
                    throw new CollectorError('UNEXPECTED_METADATA');
                }
            }
            if (scheduledDate) {
                await this.query(`INSERT INTO analytics_v2.collector_schedule_days(workspace_id,account_id,record_date,discovered_at)
                    VALUES($1,$2,$3,now()) ON CONFLICT(workspace_id,account_id,record_date) DO NOTHING`,
                    [workspaceId, accountId, scheduledDate]);
            }
            return added;
        });
    }

    private async saveAccount(data: AccountMetadata, run: Run, date: string, fillMissingAudience = false) {
        const { workspaceId, accountId } = this.binding;
        return transaction(this.query, async () => {
            await this.adopt(data);
            const row = await this.query(`INSERT INTO analytics_v2.account_observations AS current
                (workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,
                 observation_time_basis,source_provider,source_api_version,access_basis,policy_version,expires_at,metric_status,audience_kind,audience_count,likes_count,publications_count)
                SELECT $1,$2,r.id,r.mode,$3,now(),now(),$4,'fetched_at',r.provider,$5,r.access_basis,r.policy_version,
                    LEAST(now()+make_interval(days=>p.retention_days),p.expires_at),$6,$7,$8,$11,$12
                FROM analytics_v2.ingestion_runs r JOIN analytics_v2.source_policy_versions p ON p.id=r.policy_version
                WHERE r.id=$9 AND p.expires_at>clock_timestamp()
                ON CONFLICT(workspace_id,account_id,record_date) WHERE observation_key='collector-daily'
                DO UPDATE SET ingestion_run_id=EXCLUDED.ingestion_run_id,run_mode=EXCLUDED.run_mode,
                    observed_at=EXCLUDED.observed_at,fetched_at=EXCLUDED.fetched_at,source_api_version=EXCLUDED.source_api_version,
                    policy_version=EXCLUDED.policy_version,expires_at=EXCLUDED.expires_at,
                    metric_status=EXCLUDED.metric_status,audience_count=EXCLUDED.audience_count,
                    likes_count=EXCLUDED.likes_count,publications_count=EXCLUDED.publications_count
                WHERE $10::boolean AND current.audience_count IS NULL AND EXCLUDED.audience_count IS NOT NULL
                    AND current.audience_kind=EXCLUDED.audience_kind AND current.source_provider=EXCLUDED.source_provider
                    AND current.access_basis=EXCLUDED.access_basis AND current.views_count IS NULL
                    AND current.likes_count IS NULL AND current.publications_count IS NULL
                RETURNING id`,
                [workspaceId, accountId, daily, date, run.version, { audience_count: data.audience.status, views_count: missing,
                    likes_count: data.likes?.status ?? missing, publications_count: data.publications?.status ?? missing },
                    data.audienceKind, data.audience.value, run.id, fillMissingAudience,
                    data.likes?.value ?? null, data.publications?.value ?? null]);
            if (!row.rows.length) throw new Error('Account observation was not written');
            await this.query(`UPDATE analytics_v2.platform_accounts a SET display_name=$3,lookup_locator=$4,metadata_fetched_at=now(),
                source_provider=r.provider,access_basis=r.access_basis,policy_version=r.policy_version,metadata_expires_at=o.expires_at
                FROM analytics_v2.ingestion_runs r JOIN analytics_v2.account_observations o ON o.ingestion_run_id=r.id
                WHERE a.workspace_id=$1 AND a.id=$2 AND o.id=$5`,
                [workspaceId, accountId, data.displayName, data.canonicalUrl, row.rows[0].id]);
            return row.rows.length;
        });
    }

    private async saveVideo(target: Target, data: VideoDetails, run: Run, date: string) {
        const { workspaceId, accountId, platform, handle } = this.binding;
        if (data.platform !== platform || data.externalVideoId !== target.external_publication_id ||
            (data.accountHandle && data.accountHandle.toLowerCase() !== handle.toLowerCase())) {
            throw new CollectorError('UNEXPECTED_METADATA');
        }
        return transaction(this.query, async () => {
            const account = await this.query<{ external_account_id: string | null }>(
                'SELECT external_account_id FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2', [workspaceId, accountId]);
            const expected = account.rows[0].external_account_id;
            if (data.externalAccountId && expected ? data.externalAccountId !== expected : !data.accountHandle) {
                throw new CollectorError('UNEXPECTED_METADATA');
            }
            const { views, likes, comments, shares, saves } = data.metrics;
            const status = { views_count: views.status, likes_count: likes.status, comments_count: comments.status,
                shares_count: shares.status, saves_count: saves.status };
            const row = await this.query(`INSERT INTO analytics_v2.publication_observations
                (workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,
                 observation_time_basis,source_provider,source_api_version,access_basis,policy_version,expires_at,metric_status,
                 views_count,likes_count,comments_count,shares_count,saves_count)
                SELECT $1,$2,$3,r.id,r.mode,$4,$5,$5,$6,'fetched_at',r.provider,$7,r.access_basis,r.policy_version,
                    LEAST($5::timestamptz+make_interval(days=>p.retention_days),p.expires_at),$8,$9,$10,$11,$12,$13
                FROM analytics_v2.ingestion_runs r JOIN analytics_v2.source_policy_versions p ON p.id=r.policy_version
                WHERE r.id=$14 AND p.expires_at>clock_timestamp() ON CONFLICT DO NOTHING RETURNING id`,
                [workspaceId, accountId, target.id, daily, data.fetchedAt, date, run.version, status,
                    views.value, likes.value, comments.value, shares.value, saves.value, run.id]);
            if (!row.rows.length) throw new Error('Video observation was not written');
            await this.query(`UPDATE analytics_v2.publications p SET
                title=$4,description=$5,thumbnail_url=$6,published_at=COALESCE($7,p.published_at),
                published_date=COALESCE($8,p.published_date),duration_ms=$9,canonical_url=$10,
                availability='available',last_seen_at=o.fetched_at,metadata_fetched_at=o.fetched_at,metadata_expires_at=o.expires_at,
                source_provider=o.source_provider,access_basis=o.access_basis,policy_version=o.policy_version,source_api_version=o.source_api_version
                FROM analytics_v2.publication_observations o WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.id=$3 AND o.id=$11`,
                [workspaceId, accountId, target.id, data.title, data.description, data.thumbnailUrl, data.publishedAt,
                    data.publishedDate, data.durationMs, data.canonicalUrl, row.rows[0].id]);
            return row.rows.length;
        });
    }
}
