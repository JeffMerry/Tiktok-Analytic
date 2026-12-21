-- Grant a separate login SELECT on this projection only after verifying its privileges.
CREATE SCHEMA IF NOT EXISTS youtube_data_preview;
REVOKE ALL ON SCHEMA youtube_data_preview FROM PUBLIC;

CREATE OR REPLACE VIEW youtube_data_preview.jjayallday_latest AS
SELECT DISTINCT ON (p.id)
    p.external_publication_id AS video_id,
    CASE WHEN p.metadata_expires_at IS NULL OR p.metadata_expires_at > now() THEN p.title END AS title,
    CASE WHEN p.metadata_expires_at IS NULL OR p.metadata_expires_at > now()
        THEN COALESCE(p.published_date, (p.published_at AT TIME ZONE 'Asia/Bangkok')::date)::text END AS published_date,
    o.record_date::text AS record_date,
    o.views_count::text AS views, o.likes_count::text AS likes, o.comments_count::text AS comments
FROM analytics_v2.publications p
JOIN analytics_v2.platform_accounts a
    ON a.workspace_id = p.workspace_id AND a.id = p.account_id AND a.platform = p.platform
JOIN analytics_v2.publication_observations o
    ON o.workspace_id = p.workspace_id AND o.account_id = p.account_id AND o.publication_id = p.id
WHERE p.workspace_id = '5001cadc-208d-4b3c-a396-f0085164d4b8'
    AND a.id = '1c151d99-9b7e-47e0-966f-6db54c1cbc92'
    AND a.current_handle = 'jjayallday'
    AND a.external_account_id = 'UCO-tPBsrgITlo9MrM2XjnnA'
    AND a.platform = 'youtube' AND a.identity_status = 'verified'
    AND p.availability = 'available'
    AND o.observation_key = 'youtube-data-api-daily'
    AND o.source_provider = 'youtube_data_api' AND o.access_basis = 'youtube_data_api_public_daily'
    AND o.expires_at > now()
ORDER BY p.id, o.observed_at DESC, o.id DESC;

REVOKE ALL ON youtube_data_preview.jjayallday_latest FROM PUBLIC;
