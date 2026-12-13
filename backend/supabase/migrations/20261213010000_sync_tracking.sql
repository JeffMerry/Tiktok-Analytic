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
