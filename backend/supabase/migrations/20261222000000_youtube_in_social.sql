-- Phase 2 of docs/multiplatform-plan.md: YouTube moves into the social schema.

-- When the platform last returned a post. YouTube metadata must be refreshed or removed within 30 days.
ALTER TABLE social.posts ADD COLUMN last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE social.posts p SET last_seen_at = GREATEST(p.first_seen_at, COALESCE((SELECT max(fetched_at) FROM social.post_snapshots s WHERE s.post_id = p.id), p.first_seen_at));

-- How long each platform's data may be kept. NULL keeps it indefinitely.
CREATE FUNCTION social.retention_days(platform TEXT) RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE platform WHEN 'youtube' THEN 29 END
$$;

-- Deletes data older than its platform's retention. Run after each scheduled sync; safe to run any time.
CREATE FUNCTION social.purge_expired() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM social.post_snapshots s USING social.posts p, social.accounts a
    WHERE p.id = s.post_id AND a.id = p.account_id AND social.retention_days(a.platform) IS NOT NULL
      AND s.fetched_at <= now() - make_interval(days => social.retention_days(a.platform));

    DELETE FROM social.account_snapshots s USING social.accounts a
    WHERE a.id = s.account_id AND social.retention_days(a.platform) IS NOT NULL
      AND s.fetched_at <= now() - make_interval(days => social.retention_days(a.platform));

    -- A post the platform has not returned within the retention period loses its stored title and thumbnail.
    DELETE FROM social.posts p USING social.accounts a
    WHERE a.id = p.account_id AND social.retention_days(a.platform) IS NOT NULL
      AND p.last_seen_at <= now() - make_interval(days => social.retention_days(a.platform));

    -- The account row stays so its sync history and settings survive; only stored metadata is cleared.
    UPDATE social.accounts a SET display_name = NULL, avatar_url = NULL
    WHERE social.retention_days(a.platform) IS NOT NULL AND (display_name IS NOT NULL OR avatar_url IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM social.account_snapshots s WHERE s.account_id = a.id);
END $$;

-- Copies unexpired YouTube data written by the old standalone script (scripts/youtube-production-daily.cjs).
-- Safe to run again: existing rows are kept, so a second run only adds what the script wrote since.
CREATE FUNCTION social.import_analytics_v2_youtube() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF to_regclass('analytics_v2.platform_accounts') IS NULL THEN RETURN; END IF;

    INSERT INTO social.accounts (platform, platform_id, handle, access, display_name, avatar_url, created_at)
    SELECT 'youtube', pa.external_account_id, lower(pa.current_handle), 'public', pa.display_name, pa.avatar_url, COALESCE(pa.created_at, now())
    FROM analytics_v2.platform_accounts pa
    WHERE pa.platform = 'youtube' AND pa.identity_status = 'verified' AND pa.current_handle IS NOT NULL
    ON CONFLICT DO NOTHING;

    INSERT INTO social.posts (account_id, platform_post_id, format, caption, url, thumbnail_url, duration_sec, published_at, first_seen_at, last_seen_at)
    SELECT a.id, p.external_publication_id, 'video', p.title, p.canonical_url, p.thumbnail_url, (p.duration_ms / 1000)::int, p.published_at,
           COALESCE(p.created_at, now()), COALESCE(p.last_seen_at, p.metadata_fetched_at, now())
    FROM analytics_v2.publications p
    JOIN analytics_v2.platform_accounts pa ON pa.workspace_id = p.workspace_id AND pa.id = p.account_id
    JOIN social.accounts a ON a.platform = 'youtube' AND a.platform_id = pa.external_account_id
    WHERE p.platform = 'youtube' AND p.availability = 'available' AND (p.metadata_expires_at IS NULL OR p.metadata_expires_at > now())
    ON CONFLICT DO NOTHING;

    INSERT INTO social.post_snapshots (post_id, date, fetched_at, views, likes, comments, shares, saves)
    SELECT DISTINCT ON (sp.id, day) sp.id, day, o.fetched_at, o.views_count, o.likes_count, o.comments_count, o.shares_count, o.saves_count
    FROM analytics_v2.publication_observations o
    JOIN analytics_v2.publications p ON p.workspace_id = o.workspace_id AND p.id = o.publication_id
    JOIN analytics_v2.platform_accounts pa ON pa.workspace_id = p.workspace_id AND pa.id = p.account_id
    JOIN social.accounts a ON a.platform = 'youtube' AND a.platform_id = pa.external_account_id
    JOIN social.posts sp ON sp.account_id = a.id AND sp.platform_post_id = p.external_publication_id
    CROSS JOIN LATERAL (SELECT COALESCE(o.record_date, (o.fetched_at AT TIME ZONE 'Asia/Bangkok')::date) AS day) d
    WHERE p.platform = 'youtube' AND o.expires_at > now()
    ORDER BY sp.id, day, o.observed_at DESC, o.id DESC
    ON CONFLICT DO NOTHING;

    INSERT INTO social.account_snapshots (account_id, date, fetched_at, followers, likes, views, posts_count)
    SELECT DISTINCT ON (a.id, day) a.id, day, o.fetched_at, o.audience_count, o.likes_count, o.views_count, o.publications_count
    FROM analytics_v2.account_observations o
    JOIN analytics_v2.platform_accounts pa ON pa.workspace_id = o.workspace_id AND pa.id = o.account_id
    JOIN social.accounts a ON a.platform = 'youtube' AND a.platform_id = pa.external_account_id
    CROSS JOIN LATERAL (SELECT COALESCE(o.record_date, (o.fetched_at AT TIME ZONE 'Asia/Bangkok')::date) AS day) d
    WHERE pa.platform = 'youtube' AND o.expires_at > now()
    ORDER BY a.id, day, o.observed_at DESC, o.id DESC
    ON CONFLICT DO NOTHING;
END $$;

SELECT social.import_analytics_v2_youtube();
