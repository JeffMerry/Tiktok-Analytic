-- 1. ตารางเก็บข้อมูลช่อง TikTok
CREATE TABLE IF NOT EXISTS channels (
    id SERIAL PRIMARY KEY,
    username VARCHAR(100) UNIQUE NOT NULL,
    display_name VARCHAR(255),
    avatar_url TEXT,
    is_verified BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. ตารางเก็บสถิติช่องรายวัน (สำหรับ Cron Job Tracker)
CREATE TABLE IF NOT EXISTS channel_daily_stats (
    id SERIAL PRIMARY KEY,
    channel_id INT REFERENCES channels(id) ON DELETE CASCADE,
    followers INT NOT NULL,
    total_likes INT NOT NULL,
    video_count INT NOT NULL,
    record_date DATE NOT NULL,
    fetched_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(channel_id, record_date)
);

-- 3. ตารางเก็บข้อมูลระดับวิดีโอ (Metadata คงที่)
CREATE TABLE IF NOT EXISTS videos (
    id SERIAL PRIMARY KEY,
    channel_id INT REFERENCES channels(id) ON DELETE CASCADE,
    video_id VARCHAR(100) UNIQUE NOT NULL,
    caption TEXT,
    duration INT,
    cover_url TEXT,
    posted_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. ตารางเก็บสถิติตัวเลขวิดีโอ (Time-series Video Stats)
CREATE TABLE IF NOT EXISTS video_stats (
    id SERIAL PRIMARY KEY,
    video_id INT REFERENCES videos(id) ON DELETE CASCADE,
    views INT DEFAULT 0,
    likes INT DEFAULT 0,
    comments INT DEFAULT 0,
    shares INT DEFAULT 0,
    favorites INT DEFAULT 0,
    fetched_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. ตารางเก็บสถิติเชิงลึกหลังบ้าน
CREATE TABLE IF NOT EXISTS channel_insights (
    id SERIAL PRIMARY KEY,
    channel_id INT REFERENCES channels(id) ON DELETE CASCADE,
    period_start DATE,
    period_end DATE,
    gender_ratio JSONB,
    age_distribution JSONB,
    territories JSONB,
    traffic_sources JSONB,
    completion_rate NUMERIC(5, 2),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS videos_channel_posted_idx ON videos(channel_id, posted_at);
CREATE INDEX IF NOT EXISTS video_stats_latest_idx ON video_stats(video_id, fetched_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS channel_sync_state (
    username VARCHAR(100) PRIMARY KEY,
    active_run_id UUID,
    lease_expires_at TIMESTAMPTZ,
    older_cursor TEXT,
    older_due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_successful_at TIMESTAMPTZ,
    last_sweep_completed_at TIMESTAMPTZ,
    last_daily_sync_date DATE
);

CREATE TABLE IF NOT EXISTS sync_runs (
    id UUID PRIMARY KEY,
    username VARCHAR(100) NOT NULL REFERENCES channel_sync_state(username),
    source TEXT NOT NULL CHECK (source IN ('manual', 'cron', 'scheduler', 'backfill')),
    mode TEXT NOT NULL CHECK (mode IN ('latest', 'rotating', 'backfill')),
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    report_date DATE NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    profile_saved BOOLEAN NOT NULL DEFAULT FALSE,
    videos_processed INT NOT NULL DEFAULT 0,
    pages_processed INT NOT NULL DEFAULT 0,
    api_requests INT NOT NULL DEFAULT 0,
    sweep_completed BOOLEAN NOT NULL DEFAULT FALSE,
    error_code TEXT,
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS sync_runs_channel_started_idx ON sync_runs(username, started_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS api_rate_limits (
    bucket_key TEXT NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    hits INT NOT NULL CHECK (hits > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS api_rate_limits_expiry_idx ON api_rate_limits(expires_at);
