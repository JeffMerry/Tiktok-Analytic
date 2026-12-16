import db, {type DatabaseQuery} from '../config/db';
import { buildGrowth, HistoryRow } from './reporting';

export async function getGrowth(channelId: number, days: number, query: DatabaseQuery = db.query) {
    const history = await query<HistoryRow>(`
        WITH daily_video_stats AS (
            SELECT DISTINCT ON (s.video_id, (s.fetched_at AT TIME ZONE 'Asia/Bangkok')::date)
                s.video_id, s.views, (s.fetched_at AT TIME ZONE 'Asia/Bangkok')::date AS snapshot_date
            FROM video_stats s JOIN videos v ON v.id = s.video_id
            WHERE v.channel_id = $1 AND s.fetched_at >= v.posted_at
              AND s.fetched_at < (((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')
            ORDER BY s.video_id, (s.fetched_at AT TIME ZONE 'Asia/Bangkok')::date, s.fetched_at DESC, s.id DESC
        ), snapshot_intervals AS (
            SELECT *, LEAD(snapshot_date, 1, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date + 1)
                OVER (PARTITION BY video_id ORDER BY snapshot_date) AS next_date
            FROM daily_video_stats
        )
        SELECT ds.record_date::text, ds.followers, ds.total_likes, ds.video_count,
            CASE WHEN COUNT(s.video_id) = ds.video_count
                 THEN COALESCE(SUM(s.views), 0) ELSE NULL END AS total_views
        FROM channel_daily_stats ds
        LEFT JOIN snapshot_intervals s ON s.snapshot_date <= ds.record_date AND s.next_date > ds.record_date
        WHERE ds.channel_id = $1
          AND ds.record_date BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date - ($2::int - 1)
                                 AND (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date
        GROUP BY ds.id
        ORDER BY ds.record_date ASC;
    `, [channelId, days]);
    return buildGrowth(history.rows, days);
}
