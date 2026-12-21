import type { DatabaseQuery } from '../config/db';
import { getOverview, shiftDate } from '../services/overviewModel';
import { STAGING_VIEWS_COMPARISON_DAYS } from './types';

const accountMetrics = { audience: 'audience_count', views: 'views_count', likes: 'likes_count', publications: 'publications_count' } as const;
const videoMetrics = { views: 'views_count', likes: 'likes_count', comments: 'comments_count', shares: 'shares_count', saves: 'saves_count' } as const;

// The operator preview is scoped to observations written under the local experiment policy.
// A local grant cannot expose a production, import-only or expired source.
function sourceEligibility(row: 'a' | 'o' | 'v', policy: 'ap' | 'op' | 'vp', time: string, expires: 'expires_at' | 'metadata_expires_at',
    hosted: boolean) {
    const source = hosted ? "'youtube_hosted_staging' AND " + row + ".source_provider='yt_dlp'"
        : "'local_staging' AND " + row + ".source_provider IN ('yt_dlp','tiktok_rapidapi')";
    return `${row}.access_basis=${source}
        AND ${policy}.provider=${row}.source_provider AND ${policy}.access_basis=${row}.access_basis
        AND ${policy}.allowed_operations ? 'sync' AND ${policy}.effective_at<=${time}
        AND ${policy}.expires_at>${time} AND ${hosted
            ? `${policy}.allowed_operations ? 'display' AND ${row}.${expires}>${time}`
            : `(${row}.${expires} IS NULL OR ${row}.${expires}>${time})`}`;
}

function metrics(columns: Readonly<Record<string, string>>) {
    return Object.entries(columns).flatMap(([key, name]) => [
        `'${key}'`, `jsonb_build_object('value',o.${name}::text,'status',o.metric_status->>'${name}')`,
    ]).join(',');
}

function observation(columns: Readonly<Record<string, string>>) {
    return `jsonb_build_object('date',o.record_date,'observedAt',o.observed_at,'source',o.source_provider,
        'metrics',jsonb_build_object(${metrics(columns)}))`;
}

export function createStagingCollectorReader(query: DatabaseQuery, workspaceId: string, asOf: Date, hostedAccountId?: string) {
    const scope = [workspaceId, asOf.toISOString()];
    const eligible = (row: 'a' | 'o' | 'v', policy: 'ap' | 'op' | 'vp', time: string, expires: 'expires_at' | 'metadata_expires_at') =>
        sourceEligibility(row, policy, time, expires, hostedAccountId !== undefined);
    const account = (id: string) => query(`SELECT id FROM analytics_v2.platform_accounts
        WHERE workspace_id=$1 AND id=$2 AND current_handle IS NOT NULL`, [workspaceId, id]);

    return {
        async tiktokOverview(handle: string, days: number) {
            if (hostedAccountId) return null;
            const report = await getOverview(handle, days, query, asOf);
            if (!report) return null;
            const { rows } = await query<{
                date: string; followers: string | null; likes: string | null; videos: string | null;
                source: string; observed_at: string;
            }>(`WITH collected AS (
                SELECT o.record_date,o.audience_count AS followers,o.likes_count AS likes,o.publications_count AS videos,
                    o.source_provider AS source,o.observed_at,0 AS precedence
                FROM analytics_v2.account_observations o
                JOIN analytics_v2.platform_accounts a ON a.workspace_id=o.workspace_id AND a.id=o.account_id
                JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                WHERE a.workspace_id=$1 AND a.platform='tiktok' AND a.current_handle=$3 AND a.identity_status='verified'
                    AND o.audience_kind='followers' AND o.observation_key='collector-daily' AND o.observed_at<=$2
                    AND (o.audience_count IS NOT NULL OR o.likes_count IS NOT NULL OR o.publications_count IS NOT NULL)
                    AND ${eligible('o', 'op', '$2', 'expires_at')}
                    AND o.record_date BETWEEN $4::date AND $5::date
            ), history(record_date,followers,likes,videos,source,observed_at,precedence) AS (
                SELECT d.record_date,d.followers,d.total_likes,d.video_count,'legacy',d.fetched_at,1
                FROM public.channel_daily_stats d JOIN public.channels c ON c.id=d.channel_id
                WHERE c.username=$3 AND d.record_date BETWEEN $4::date AND $5::date
                    AND EXISTS (SELECT 1 FROM collected)
                UNION ALL SELECT * FROM collected
            )
            SELECT DISTINCT ON (record_date) record_date::text AS date,followers::text,likes::text,videos::text,
                source,observed_at::text FROM history
            ORDER BY record_date,precedence DESC,observed_at DESC`,
            [...scope, handle, report.previous.baseline, shiftDate(report.period.end, 1)]);
            const collected = rows.filter(row => row.source !== 'legacy');
            if (!collected.length) return report;

            const history = new Map(rows.map(row => [row.date, row]));
            const integer = (value: string | null | undefined) => value != null && Number.isSafeInteger(Number(value)) ? Number(value) : null;
            const delta = (start: string, end: string, field: 'followers' | 'likes') => {
                const first = integer(history.get(start)?.[field]), last = integer(history.get(end)?.[field]);
                return first === null || last === null ? null : last - first;
            };
            for (const period of [report.period, report.previous]) {
                period.followers = delta(period.baseline, period.end, 'followers');
                period.channelLikes = delta(period.baseline, period.end, 'likes');
                period.observedDays = rows.filter(row => row.date >= period.start && row.date <= period.end).length;
                period.boundaryDaysAvailable = history.has(period.baseline) && history.has(period.end);
            }
            for (const point of report.daily) {
                const yesterday = shiftDate(point.date, -1);
                point.followersTotal = integer(history.get(point.date)?.followers);
                point.followers = delta(yesterday, point.date, 'followers');
                point.likes = delta(yesterday, point.date, 'likes');
            }
            const { followers: current } = report.period, { followers: previous } = report.previous;
            const difference = current === null || previous === null ? null : current - previous;
            report.comparison.followers = {
                current, previous, difference,
                percent: difference === null || previous === null || previous <= 0 ? null : Number((difference / previous * 100).toFixed(2)),
            };
            const profileDay = report.profile.recordedDate ?? '';
            const newTotals = collected.filter(row => row.date > profileDay);
            const latest = newTotals.at(-1);
            // Keep the date and all counters tied to the same observation.
            if (latest) {
                report.profile = { ...report.profile, followers: integer(latest.followers), likes: integer(latest.likes),
                    videoCount: integer(latest.videos), recordedDate: latest.date, updatedAt: latest.observed_at };
                report.quality.reportedVideos = report.profile.videoCount;
            }
            return report;
        },
        async accounts(platform: 'tiktok' | 'youtube' | null) {
            const { rows } = await query(`SELECT a.id,a.platform,a.external_account_id AS "externalAccountId",a.current_handle AS handle,
                CASE WHEN ${eligible('a', 'ap', '$2', 'metadata_expires_at')} THEN a.display_name END AS "displayName",
                CASE WHEN ${eligible('a', 'ap', '$2', 'metadata_expires_at')} THEN a.lookup_locator END AS "canonicalUrl",
                CASE WHEN a.platform='tiktok' THEN 'followers' ELSE 'subscribers' END AS "audienceKind",
                latest.data AS latest
                FROM analytics_v2.platform_accounts a LEFT JOIN analytics_v2.source_policy_versions ap ON ap.id=a.policy_version
                LEFT JOIN LATERAL (
                    SELECT ${observation(accountMetrics)} AS data FROM analytics_v2.account_observations o
                    JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                    WHERE o.workspace_id=a.workspace_id AND o.account_id=a.id AND ${eligible('o', 'op', '$2', 'expires_at')}
                    ORDER BY o.observed_at DESC,o.id DESC LIMIT 1
                ) latest ON true
                WHERE a.workspace_id=$1 AND a.current_handle IS NOT NULL AND ($3::text IS NULL OR a.platform=$3)
                    AND ($4::uuid IS NULL OR a.id=$4 AND a.platform='youtube')
                ORDER BY a.platform,a.current_handle,a.id LIMIT 100`, [...scope, platform, hostedAccountId ?? null]);
            return rows;
        },
        async publications(accountId: string, page: number, limit: number) {
            if (hostedAccountId && accountId !== hostedAccountId) return null;
            if (!(await account(accountId)).rows.length) return null;
            const { rows } = await query(`SELECT v.id,v.platform,v.external_publication_id AS "externalVideoId",
                left(v.title,512) AS title,left(v.description,2048) AS description,v.thumbnail_url AS "thumbnailUrl",
                v.canonical_url AS "canonicalUrl",v.published_at AS "publishedAt",v.published_date::text AS "publishedDate",
                v.duration_ms::text AS "durationMs",latest.data AS latest,
                CASE WHEN latest.views_count>=baseline.views_count THEN jsonb_build_object(
                    'views',(latest.views_count-baseline.views_count)::text,'fromDate',baseline.record_date,'toDate',latest.record_date,
                    'fromObservedAt',baseline.observed_at,'toObservedAt',latest.observed_at,
                    'days',latest.record_date-baseline.record_date
                ) END AS "viewsChange7d"
                FROM analytics_v2.publications v JOIN analytics_v2.source_policy_versions vp ON vp.id=v.policy_version
                LEFT JOIN LATERAL (
                    SELECT ${observation(videoMetrics)} AS data,o.views_count,o.record_date,o.observed_at,o.source_provider,
                        o.metric_definitions->>'views_count' AS views_definition
                    FROM analytics_v2.publication_observations o
                    JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                    WHERE o.workspace_id=v.workspace_id AND o.account_id=v.account_id AND o.publication_id=v.id
                    AND ${eligible('o', 'op', '$2', 'expires_at')}
                    ORDER BY o.observed_at DESC,o.id DESC LIMIT 1
                ) latest ON true
                LEFT JOIN LATERAL (
                    SELECT o.views_count,o.record_date,o.observed_at FROM analytics_v2.publication_observations o
                    JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                    WHERE v.platform='youtube' AND o.workspace_id=v.workspace_id AND o.account_id=v.account_id AND o.publication_id=v.id
                    AND o.record_date BETWEEN latest.record_date-$6::int AND latest.record_date-1
                    AND o.observed_at<latest.observed_at AND o.views_count IS NOT NULL
                    AND o.source_provider=latest.source_provider AND o.metric_definitions->>'views_count'=latest.views_definition
                    AND ${eligible('o', 'op', '$2', 'expires_at')}
                    ORDER BY o.record_date ASC,o.observed_at DESC,o.id DESC LIMIT 1
                ) baseline ON true
                WHERE v.workspace_id=$1 AND v.account_id=$3 AND ${eligible('v', 'vp', '$2', 'metadata_expires_at')}
                ORDER BY COALESCE(v.published_date,(v.published_at AT TIME ZONE 'Asia/Bangkok')::date) DESC NULLS LAST,
                    v.published_at DESC NULLS LAST,v.id LIMIT $4 OFFSET $5`,
            [...scope, accountId, limit + 1, (page - 1) * limit, STAGING_VIEWS_COMPARISON_DAYS]);
            return { items: rows.slice(0, limit), pagination: { page, limit, hasNextPage: rows.length > limit } };
        },
        async accountStats(accountId: string, days: number) {
            if (hostedAccountId && accountId !== hostedAccountId) return null;
            if (!(await account(accountId)).rows.length) return null;
            const { rows } = await query(`SELECT DISTINCT ON (o.record_date) ${observation(accountMetrics)} AS data
                FROM analytics_v2.account_observations o JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                WHERE o.workspace_id=$1 AND o.account_id=$3 AND ${eligible('o', 'op', '$2', 'expires_at')}
                AND o.record_date BETWEEN ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date-($4::int-1)
                    AND ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date
                ORDER BY o.record_date DESC,o.observed_at DESC,o.id DESC`, [...scope, accountId, days]);
            return { observations: rows.map(row => row.data) };
        },
        async youtubeOverview(accountId: string, days: number) {
            if (hostedAccountId && accountId !== hostedAccountId) return null;
            const channel = await query(`SELECT id FROM analytics_v2.platform_accounts
                WHERE workspace_id=$1 AND id=$2 AND platform='youtube' AND current_handle IS NOT NULL`, [workspaceId, accountId]);
            if (!channel.rows.length) return null;

            const { rows } = await query(`WITH window_end AS (
                SELECT ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date AS today
            ), videos AS (
                SELECT v.id,v.external_publication_id,left(v.title,512) AS title,v.published_at,v.duration_ms,v.thumbnail_url,
                    COALESCE(v.published_date,(v.published_at AT TIME ZONE 'Asia/Bangkok')::date) AS published_date
                FROM analytics_v2.publications v
                JOIN analytics_v2.source_policy_versions vp ON vp.id=v.policy_version
                WHERE v.workspace_id=$1 AND v.account_id=$3 AND v.platform='youtube'
                AND ${eligible('v', 'vp', '$2', 'metadata_expires_at')}
            ), daily AS (
                SELECT DISTINCT ON (o.publication_id,o.record_date)
                    o.publication_id,o.record_date,o.observed_at,o.views_count,o.likes_count,o.comments_count,o.source_provider,
                    o.metric_definitions->>'views_count' AS definition
                FROM analytics_v2.publication_observations o
                JOIN videos v ON v.id=o.publication_id
                JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                CROSS JOIN window_end w
                WHERE o.workspace_id=$1 AND o.account_id=$3 AND ${eligible('o', 'op', '$2', 'expires_at')}
                AND o.observed_at<=$2 AND o.record_date BETWEEN w.today-2*$4::int AND w.today
                ORDER BY o.publication_id,o.record_date,o.observed_at DESC,o.id DESC
            ), pairs AS (
                SELECT d.publication_id,d.record_date,d.views_count-p.views_count AS views
                FROM daily d JOIN daily p ON p.publication_id=d.publication_id AND p.record_date=d.record_date-1
                    AND p.source_provider=d.source_provider AND p.definition=d.definition AND p.observed_at<d.observed_at
                CROSS JOIN window_end w
                WHERE d.views_count>=p.views_count AND d.record_date>w.today-$4::int
            ), changes AS (
                SELECT record_date,SUM(views)::text AS views,COUNT(*)::int AS clips FROM pairs GROUP BY record_date
            ), latest AS (
                SELECT DISTINCT ON (publication_id) publication_id,views_count,likes_count,comments_count
                FROM daily CROSS JOIN window_end w WHERE record_date>=w.today-$4::int
                ORDER BY publication_id,record_date DESC
            ), published AS (
                SELECT videos.*,latest.views_count,latest.likes_count,latest.comments_count
                FROM videos CROSS JOIN window_end w LEFT JOIN latest ON latest.publication_id=videos.id
                WHERE videos.published_date BETWEEN w.today-$4::int+1 AND w.today
            ), top_published AS (
                SELECT * FROM published WHERE views_count IS NOT NULL ORDER BY views_count DESC,id LIMIT 5
            ), ranked_published AS (
                SELECT views_count,ROW_NUMBER() OVER (ORDER BY views_count,id) AS rank,COUNT(*) OVER () AS total
                FROM published WHERE views_count IS NOT NULL
            ), top_changes AS (
                SELECT v.id,v.external_publication_id,v.title,SUM(p.views) AS views,COUNT(*)::int AS days,
                    MAX(p.record_date) AS through_date
                FROM pairs p JOIN videos v ON v.id=p.publication_id
                GROUP BY v.id,v.external_publication_id,v.title
                HAVING SUM(p.views)>0 ORDER BY SUM(p.views) DESC,v.id LIMIT 5
            ), comparable_periods AS (
                SELECT SUM(e.views_count-m.views_count)::text AS current,SUM(m.views_count-b.views_count)::text AS previous,
                    COUNT(*)::int AS clips
                FROM daily e JOIN daily m ON m.publication_id=e.publication_id AND m.record_date=e.record_date-$4::int
                    AND m.source_provider=e.source_provider AND m.definition=e.definition AND m.observed_at<e.observed_at
                JOIN daily b ON b.publication_id=e.publication_id AND b.record_date=m.record_date-$4::int
                    AND b.source_provider=e.source_provider AND b.definition=e.definition AND b.observed_at<m.observed_at
                CROSS JOIN window_end w
                WHERE e.record_date=w.today AND e.views_count>=m.views_count AND m.views_count>=b.views_count
            )
            SELECT (SELECT COUNT(*)::int FROM videos) AS "trackedClips",
                (SELECT COUNT(views_count)::int FROM latest) AS "measuredClips",
                (SELECT SUM(views_count)::text FROM latest) AS "latestViews",
                (SELECT SUM(views)::text FROM pairs) AS "observedViews",
                (SELECT COUNT(DISTINCT publication_id)::int FROM pairs) AS "observedClips",
                (SELECT row_to_json(comparable_periods) FROM comparable_periods) AS comparison,
                (SELECT COUNT(*)::int FROM published) AS "publishedClips",
                (SELECT COUNT(views_count)::int FROM published) AS "measuredNewClips",
                (SELECT ROUND(AVG(views_count))::text FROM published) AS "averageNewViews",
                (SELECT TRIM_SCALE(AVG(views_count))::text FROM ranked_published
                    WHERE rank IN ((total+1)/2,(total+2)/2)) AS "medianNewViews",
                (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'externalVideoId',external_publication_id,
                    'title',title,'publishedAt',published_at,'publishedDate',published_date,'durationMs',duration_ms::text,'thumbnail',thumbnail_url,
                    'views',views_count::text,'likes',likes_count::text,'comments',comments_count::text)
                    ORDER BY views_count DESC,id),'[]'::jsonb) FROM top_published) AS "topPublished",
                (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'externalVideoId',external_publication_id,
                    'title',title,'views',views::text,'days',days,'throughDate',through_date)
                    ORDER BY views DESC,id),'[]'::jsonb) FROM top_changes) AS "topChanges",
                jsonb_agg(jsonb_build_object('date',w.today-offsets.days,'views',changes.views,
                    'clips',COALESCE(changes.clips,0)) ORDER BY offsets.days DESC) AS daily
            FROM window_end w CROSS JOIN generate_series(0,$4::int-1) AS offsets(days)
            LEFT JOIN changes ON changes.record_date=w.today-offsets.days`, [...scope, accountId, days]);
            return rows[0];
        },
        async publicationStats(accountId: string, publicationId: string, days: number) {
            if (hostedAccountId && accountId !== hostedAccountId) return null;
            const video = await query(`SELECT v.id,v.external_publication_id AS "externalVideoId",left(v.title,512) AS title
                FROM analytics_v2.publications v JOIN analytics_v2.source_policy_versions vp ON vp.id=v.policy_version
                WHERE v.workspace_id=$1 AND v.account_id=$3 AND v.id=$4 AND ${eligible('v', 'vp', '$2', 'metadata_expires_at')}`,
                [...scope, accountId, publicationId]);
            if (!video.rows.length) return null;
            const { rows } = await query(`SELECT DISTINCT ON (o.record_date) ${observation(videoMetrics)} AS data
                FROM analytics_v2.publication_observations o JOIN analytics_v2.source_policy_versions op ON op.id=o.policy_version
                WHERE o.workspace_id=$1 AND o.account_id=$3 AND o.publication_id=$4 AND ${eligible('o', 'op', '$2', 'expires_at')}
                AND o.record_date BETWEEN ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date-($5::int-1)
                    AND ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date
                ORDER BY o.record_date DESC,o.observed_at DESC,o.id DESC`, [...scope, accountId, publicationId, days]);
            return { publication: video.rows[0], observations: rows.map(row => row.data) };
        },
    };
}
