-- One set of tables for TikTok, YouTube, Instagram and Facebook (docs/multiplatform-plan.md).
-- Additive: the original TikTok tables in public stay untouched as a read-only fallback.
CREATE SCHEMA IF NOT EXISTS social;

CREATE TABLE social.accounts (
    id            BIGSERIAL PRIMARY KEY,
    platform      TEXT NOT NULL CHECK (platform IN ('tiktok','youtube','instagram','facebook')),
    platform_id   TEXT,                       -- permanent platform identifier when known
    handle        TEXT NOT NULL,              -- current @handle / page username, lower case
    access        TEXT NOT NULL DEFAULT 'public' CHECK (access IN ('public','owned')),
    display_name  TEXT,
    avatar_url    TEXT,
    is_verified   BOOLEAN NOT NULL DEFAULT false,
    is_active     BOOLEAN NOT NULL DEFAULT true,  -- false stops scheduled sync, keeps history
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (platform, handle),
    UNIQUE (platform, platform_id)
);

CREATE TABLE social.posts (
    id               BIGSERIAL PRIMARY KEY,
    account_id       BIGINT NOT NULL REFERENCES social.accounts(id),
    platform_post_id TEXT NOT NULL,
    format           TEXT NOT NULL DEFAULT 'unknown',  -- video, short, reel, post, carousel, story, live
    caption          TEXT,
    url              TEXT,
    thumbnail_url    TEXT,
    duration_sec     INTEGER,
    published_at     TIMESTAMPTZ,
    first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (account_id, platform_post_id)
);
CREATE INDEX posts_account_published_idx ON social.posts (account_id, published_at);

-- One row per account per Bangkok date; a later fetch on the same date replaces it.
-- NULL means the platform did not return the value; it is never stored as 0.
CREATE TABLE social.account_snapshots (
    account_id   BIGINT NOT NULL REFERENCES social.accounts(id),
    date         DATE NOT NULL,
    fetched_at   TIMESTAMPTZ NOT NULL,
    followers    BIGINT CHECK (followers >= 0),
    likes        BIGINT CHECK (likes >= 0),
    views        BIGINT CHECK (views >= 0),
    posts_count  BIGINT CHECK (posts_count >= 0),
    extra        JSONB NOT NULL DEFAULT '{}',    -- platform-specific metrics, e.g. reach
    PRIMARY KEY (account_id, date)
);

CREATE TABLE social.post_snapshots (
    post_id     BIGINT NOT NULL REFERENCES social.posts(id) ON DELETE CASCADE,
    date        DATE NOT NULL,
    fetched_at  TIMESTAMPTZ NOT NULL,
    views       BIGINT CHECK (views >= 0),
    likes       BIGINT CHECK (likes >= 0),
    comments    BIGINT CHECK (comments >= 0),
    shares      BIGINT CHECK (shares >= 0),
    saves       BIGINT CHECK (saves >= 0),
    extra       JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY (post_id, date)
);

-- OAuth tokens for owned Instagram/Facebook accounts, encrypted by the application.
CREATE TABLE social.account_credentials (
    account_id    BIGINT PRIMARY KEY REFERENCES social.accounts(id),
    provider      TEXT NOT NULL,
    token_cipher  TEXT NOT NULL,
    scopes        TEXT[] NOT NULL DEFAULT '{}',
    expires_at    TIMESTAMPTZ,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE social.sync_state (
    account_id        BIGINT PRIMARY KEY REFERENCES social.accounts(id),
    active_run_id     UUID,
    lease_expires_at  TIMESTAMPTZ,
    cursor            TEXT,                    -- where the older-post scan continues
    cursor_due_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_success_at   TIMESTAMPTZ,
    last_full_scan_at TIMESTAMPTZ,
    last_daily_date   DATE
);

CREATE TABLE social.sync_runs (
    id               UUID PRIMARY KEY,
    account_id       BIGINT NOT NULL REFERENCES social.accounts(id),
    source           TEXT NOT NULL CHECK (source IN ('manual','cron','scheduler','backfill')),
    mode             TEXT NOT NULL CHECK (mode IN ('latest','rotating','backfill')),
    status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','partial','failed')),
    report_date      DATE NOT NULL,
    started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at      TIMESTAMPTZ,
    profile_saved    BOOLEAN NOT NULL DEFAULT false,
    posts_processed  INTEGER NOT NULL DEFAULT 0,
    pages_processed  INTEGER NOT NULL DEFAULT 0,
    api_requests     INTEGER NOT NULL DEFAULT 0,
    sweep_completed  BOOLEAN NOT NULL DEFAULT false,
    error_code       TEXT,
    error_message    TEXT
);
CREATE INDEX sync_runs_account_started_idx ON social.sync_runs (account_id, started_at DESC, id DESC);

-- Copies the original TikTok tables. Safe to run again: existing rows are kept, so a second
-- run only adds rows that an old application process wrote after the first copy.
CREATE FUNCTION social.import_legacy_tiktok() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO social.accounts (id, platform, handle, display_name, avatar_url, is_verified, created_at)
    SELECT id, 'tiktok', username, display_name, avatar_url, COALESCE(is_verified, false), COALESCE(created_at, now())
    FROM public.channels
    ON CONFLICT DO NOTHING;
    -- Copied ids are explicit; move the sequence past them before generating new ones.
    PERFORM setval(pg_get_serial_sequence('social.accounts', 'id'), COALESCE((SELECT max(id) FROM social.accounts), 0) + 1, false);

    -- A sync attempt can exist for a handle whose profile was never saved.
    INSERT INTO social.accounts (platform, handle)
    SELECT 'tiktok', username FROM public.channel_sync_state
    ON CONFLICT DO NOTHING;

    INSERT INTO social.posts (id, account_id, platform_post_id, format, caption, thumbnail_url, duration_sec, published_at, first_seen_at)
    SELECT id, channel_id, video_id, 'video', caption, cover_url, duration, posted_at, COALESCE(created_at, now())
    FROM public.videos WHERE channel_id IS NOT NULL
    ON CONFLICT DO NOTHING;

    INSERT INTO social.account_snapshots (account_id, date, fetched_at, followers, likes, posts_count)
    SELECT channel_id, record_date, COALESCE(fetched_at, record_date::timestamp AT TIME ZONE 'Asia/Bangkok'),
           NULLIF(GREATEST(followers, -1), -1), NULLIF(GREATEST(total_likes, -1), -1), NULLIF(GREATEST(video_count, -1), -1)
    FROM public.channel_daily_stats WHERE channel_id IS NOT NULL
    ON CONFLICT DO NOTHING;

    -- Reports always used the latest sample of each Bangkok date, so only that sample is kept.
    INSERT INTO social.post_snapshots (post_id, date, fetched_at, views, likes, comments, shares, saves)
    SELECT DISTINCT ON (video_id, (fetched_at AT TIME ZONE 'Asia/Bangkok')::date)
           video_id, (fetched_at AT TIME ZONE 'Asia/Bangkok')::date, fetched_at,
           NULLIF(GREATEST(views, -1), -1), NULLIF(GREATEST(likes, -1), -1), NULLIF(GREATEST(comments, -1), -1),
           NULLIF(GREATEST(shares, -1), -1), NULLIF(GREATEST(favorites, -1), -1)
    FROM public.video_stats
    WHERE video_id IS NOT NULL AND fetched_at IS NOT NULL
    ORDER BY video_id, (fetched_at AT TIME ZONE 'Asia/Bangkok')::date, fetched_at DESC, id DESC
    ON CONFLICT DO NOTHING;

    INSERT INTO social.sync_state (account_id, cursor, cursor_due_at, last_success_at, last_full_scan_at, last_daily_date)
    SELECT a.id, s.older_cursor, s.older_due_at, s.last_successful_at, s.last_sweep_completed_at, s.last_daily_sync_date
    FROM public.channel_sync_state s JOIN social.accounts a ON a.platform = 'tiktok' AND a.handle = s.username
    ON CONFLICT DO NOTHING;

    INSERT INTO social.sync_runs (id, account_id, source, mode, status, report_date, started_at, finished_at, profile_saved,
                                  posts_processed, pages_processed, api_requests, sweep_completed, error_code, error_message)
    SELECT r.id, a.id, r.source, r.mode, r.status, r.report_date, r.started_at, r.finished_at, r.profile_saved,
           r.videos_processed, r.pages_processed, r.api_requests, r.sweep_completed, r.error_code, r.error_message
    FROM public.sync_runs r JOIN social.accounts a ON a.platform = 'tiktok' AND a.handle = r.username
    ON CONFLICT DO NOTHING;

    PERFORM setval(pg_get_serial_sequence('social.accounts', 'id'), COALESCE((SELECT max(id) FROM social.accounts), 0) + 1, false);
    PERFORM setval(pg_get_serial_sequence('social.posts', 'id'), COALESCE((SELECT max(id) FROM social.posts), 0) + 1, false);
END $$;

SELECT social.import_legacy_tiktok();
