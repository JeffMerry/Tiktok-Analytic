-- Operational state is additive. NULL historical progress means unknown, never an invented zero.
ALTER TABLE analytics_v2.ingestion_runs
 ADD COLUMN pages_processed INTEGER CHECK(pages_processed>=0),
 ADD COLUMN sweep_completed BOOLEAN,
 ADD COLUMN profile_saved BOOLEAN,
 ADD COLUMN videos_processed BIGINT CHECK(videos_processed>=0),
 ADD COLUMN error_message_safe VARCHAR(256);
ALTER TABLE analytics_v2.source_policy_versions ADD COLUMN expires_at TIMESTAMPTZ;

UPDATE analytics_v2.ingestion_runs r SET
 pages_processed=CASE WHEN jsonb_typeof(s.cursor->'run_pages'->r.id::text)='number'
   AND (s.cursor->'run_pages'->>r.id::text) ~ '^[0-9]{1,9}$'
   THEN (s.cursor->'run_pages'->>r.id::text)::integer END,
 sweep_completed=CASE WHEN jsonb_typeof(s.cursor->'run_sweeps'->r.id::text)='boolean'
   THEN (s.cursor->'run_sweeps'->>r.id::text)::boolean END
 FROM analytics_v2.account_sync_state s
 WHERE r.workspace_id=s.workspace_id AND r.account_id=s.account_id AND r.provider=s.provider;
UPDATE analytics_v2.ingestion_runs r SET profile_saved=true
 WHERE EXISTS(SELECT 1 FROM analytics_v2.account_observations o WHERE o.ingestion_run_id=r.id);
UPDATE analytics_v2.ingestion_runs SET error_message_safe='Sync failed; inspect the error code' WHERE error_code IS NOT NULL;
-- Arbitrary historical messages are not copied into durable audit storage.
UPDATE analytics_v2.account_sync_state SET cursor=cursor-'run_errors';

CREATE TABLE analytics_v2.provider_budgets (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), provider TEXT NOT NULL CHECK(provider='tiktok_rapidapi'),
 subscription_key UUID NOT NULL UNIQUE,
 window_start TIMESTAMPTZ NOT NULL, window_end TIMESTAMPTZ NOT NULL CHECK(window_end>window_start),
 approved_until TIMESTAMPTZ NOT NULL, audit_expires_at TIMESTAMPTZ NOT NULL,
 request_limit INTEGER CHECK(request_limit>=0), used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0),
 remaining INTEGER CHECK(remaining>=0), blocked_until TIMESTAMPTZ,
 status TEXT NOT NULL CHECK(status IN ('approved','held')),
 CHECK(audit_expires_at>=window_end)
);
CREATE TABLE analytics_v2.request_reservations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), budget_id UUID NOT NULL REFERENCES analytics_v2.provider_budgets(id),
 workspace_id UUID NOT NULL, account_id UUID NOT NULL, run_id UUID NOT NULL,
 endpoint TEXT NOT NULL CHECK(endpoint IN ('/user/info','/user/posts')),
 reserved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), expires_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','succeeded','failed','unknown')),
 http_status INTEGER CHECK(http_status BETWEEN 100 AND 599),
 FOREIGN KEY(workspace_id,account_id,run_id) REFERENCES analytics_v2.ingestion_runs(workspace_id,account_id,id)
);
CREATE INDEX request_reservations_expiry ON analytics_v2.request_reservations(expires_at);
CREATE INDEX run_progress_account ON analytics_v2.ingestion_runs(workspace_id,account_id,started_at,id);
CREATE TABLE analytics_v2.retention_checkpoints (
 singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK(singleton),
 last_completed_at TIMESTAMPTZ NOT NULL, removed_rows INTEGER NOT NULL CHECK(removed_rows>=0)
);
ALTER TABLE analytics_v2.ingestion_runs ADD COLUMN audit_expires_at TIMESTAMPTZ;
UPDATE analytics_v2.ingestion_runs r SET audit_expires_at=LEAST(
 CASE WHEN p.retention_days IS NOT NULL THEN r.started_at+make_interval(days=>p.retention_days) END,p.expires_at)
 FROM analytics_v2.source_policy_versions p WHERE p.id=r.policy_version;
UPDATE analytics_v2.ingestion_runs SET error_code='SYNC_FAILED'
 WHERE error_code IS NOT NULL AND error_code NOT IN ('HTTP_429','STORAGE_ERROR','LEASE_LOST','INTERRUPTED','SYNC_FAILED','QUOTA_EXHAUSTED','BUDGET_SCOPE_MISMATCH','UPSTREAM_UNAVAILABLE','UPSTREAM_RATE_LIMIT','UPSTREAM_REJECTED','PROVIDER_ACCOUNT_MISMATCH','PROVIDER_MISMATCH','REQUEST_BUDGET_EXCEEDED','ALREADY_SYNCED_TODAY','EMPTY_VIDEO_RESPONSE','INVALID_PAGINATION','USERNAME_CHANGED','INVALID_UPSTREAM_DATA','WRITER_PAUSED','SYNC_BUSY');
