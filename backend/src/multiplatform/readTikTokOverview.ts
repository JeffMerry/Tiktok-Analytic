import type { DatabaseQuery } from '../config/db';
import { getOverview } from '../services/overviewModel';

/** Staging parity adapter for imported TikTok data. It deliberately preserves legacy IDs. */
export async function readV2TikTokOverview(query: DatabaseQuery, accountId: string, days: number, now = new Date()) {
  const account = await query<{ current_handle: string }>(`SELECT current_handle FROM analytics_v2.platform_accounts
    WHERE id=$1 AND platform='tiktok' AND (metadata_expires_at IS NULL OR metadata_expires_at>$2)`, [accountId, now]);
  if (!account.rows.length) return null;
  const projected: DatabaseQuery = (sql, params = []) => {
    const id = `$${params.length + 1}`, at = `$${params.length + 2}`;
    return query(`WITH
      channels AS (SELECT m.legacy_id::integer AS id,a.current_handle AS username,a.display_name,a.avatar_url,a.is_verified,a.created_at
        FROM analytics_v2.platform_accounts a JOIN analytics_v2.legacy_mappings m ON m.target_id=a.id AND m.entity='channels'
        WHERE a.id=${id}),
      channel_daily_stats AS (SELECT m.legacy_id::integer AS id,c.id AS channel_id,o.audience_count AS followers,
        o.likes_count AS total_likes,o.publications_count AS video_count,o.record_date,o.fetched_at
        FROM analytics_v2.account_observations o JOIN analytics_v2.legacy_mappings m ON m.target_id=o.id AND m.entity='channel_daily_stats'
        JOIN channels c ON true WHERE o.account_id=${id} AND (o.expires_at IS NULL OR o.expires_at>${at})),
      videos AS (SELECT m.legacy_id::integer AS id,c.id AS channel_id,p.external_publication_id AS video_id,p.description AS caption,
        (p.duration_ms/1000)::integer AS duration,p.thumbnail_url AS cover_url,p.published_at AS posted_at,p.created_at
        FROM analytics_v2.publications p JOIN analytics_v2.legacy_mappings m ON m.target_id=p.id AND m.entity='videos'
        JOIN channels c ON true WHERE p.account_id=${id} AND (p.metadata_expires_at IS NULL OR p.metadata_expires_at>${at})),
      video_stats AS (SELECT m.legacy_id::integer AS id,v.id AS video_id,o.views_count AS views,o.likes_count AS likes,
        o.comments_count AS comments,o.shares_count AS shares,o.saves_count AS favorites,o.fetched_at
        FROM analytics_v2.publication_observations o JOIN analytics_v2.legacy_mappings m ON m.target_id=o.id AND m.entity='video_stats'
        JOIN analytics_v2.legacy_mappings p ON p.target_id=o.publication_id AND p.entity='videos'
        JOIN videos v ON v.id=p.legacy_id::integer WHERE o.account_id=${id} AND (o.expires_at IS NULL OR o.expires_at>${at}))
      ${sql}`, [...params, accountId, now]);
  };
  return getOverview(account.rows[0].current_handle, days, projected, now);
}
