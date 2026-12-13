-- Upgrade legacy or current schemas without dropping data.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='videos' AND column_name='tiktok_video_id')
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='videos' AND column_name='video_id') THEN
        ALTER TABLE videos RENAME COLUMN tiktok_video_id TO video_id;
    END IF;
END $$;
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
ALTER TABLE videos ADD COLUMN IF NOT EXISTS cover_url TEXT;
DO $$ BEGIN
    IF to_regclass('public.daily_stats') IS NOT NULL THEN
        INSERT INTO channel_daily_stats(channel_id, followers, total_likes, video_count, record_date, fetched_at)
        SELECT channel_id, followers_count, likes_count, video_count, record_date, fetched_at FROM daily_stats
        ON CONFLICT(channel_id, record_date) DO NOTHING;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='videos' AND column_name='views_count') THEN
        -- These are current measurements, not measurements at the video's posting date.
        INSERT INTO video_stats(video_id, views, likes, comments, shares, fetched_at)
        SELECT v.id, v.views_count, v.likes_count, v.comments_count, v.shares_count, CURRENT_TIMESTAMP
        FROM videos v WHERE NOT EXISTS (SELECT 1 FROM video_stats s WHERE s.video_id=v.id);
    END IF;
    IF to_regclass('public.channel_private_insights') IS NOT NULL THEN
        INSERT INTO channel_insights(channel_id, gender_ratio, age_distribution, territories, traffic_sources, completion_rate, updated_at)
        SELECT old.channel_id, old.gender_ratio, old.age_distribution, old.top_territories, old.traffic_sources, old.completion_rate, old.updated_at
        FROM channel_private_insights old WHERE NOT EXISTS (SELECT 1 FROM channel_insights i WHERE i.channel_id=old.channel_id);
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS videos_channel_posted_idx ON videos(channel_id, posted_at);
CREATE INDEX IF NOT EXISTS video_stats_latest_idx ON video_stats(video_id, fetched_at DESC, id DESC);
