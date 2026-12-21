import db, {type DatabaseQuery} from '../config/db';
import { buildGrowth, HistoryRow, reportingDate } from './reporting';

export async function getGrowth(accountId: number, days: number, query: DatabaseQuery = db.query, now = new Date()) {
    // For each day, every post contributes its most recent snapshot taken on or before that day.
    const history = await query<HistoryRow>(`
        WITH daily_video_stats AS (
            SELECT s.post_id, s.views, s.date AS snapshot_date
            FROM social.post_snapshots s JOIN social.posts v ON v.id = s.post_id
            WHERE v.account_id = $1 AND s.fetched_at >= v.published_at AND s.date <= $3::date
        ), snapshot_intervals AS (
            SELECT *, LEAD(snapshot_date, 1, $3::date + 1)
                OVER (PARTITION BY post_id ORDER BY snapshot_date) AS next_date
            FROM daily_video_stats
        )
        SELECT ds.date::text AS record_date, ds.followers, ds.likes AS total_likes, ds.posts_count AS video_count,
            CASE WHEN COUNT(s.post_id) = ds.posts_count
                 THEN COALESCE(SUM(s.views), 0) ELSE NULL END AS total_views
        FROM social.account_snapshots ds
        LEFT JOIN snapshot_intervals s ON s.snapshot_date <= ds.date AND s.next_date > ds.date
        WHERE ds.account_id = $1
          AND ds.date BETWEEN $3::date - ($2::int - 1) AND $3::date
        GROUP BY ds.account_id, ds.date
        ORDER BY ds.date ASC;
    `, [accountId, days, reportingDate(now)]);
    return buildGrowth(history.rows, days);
}
