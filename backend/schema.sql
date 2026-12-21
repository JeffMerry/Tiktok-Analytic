-- Original TikTok tables (public schema). Since 2026-12-21 the application reads and writes the
-- social schema instead: supabase/migrations/20261221000000_social_schema.sql. These tables stay
-- as a read-only fallback until a later cleanup migration drops them.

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

-- Multiplatform foundation bootstrap (20261216000000).
-- Additive foundation. Public legacy tables remain the import source.
CREATE SCHEMA analytics_v2;
CREATE TABLE analytics_v2.workspaces (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE analytics_v2.workspace_members (workspace_id UUID NOT NULL REFERENCES analytics_v2.workspaces(id), auth_issuer TEXT NOT NULL, auth_subject TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','editor','viewer')), PRIMARY KEY(workspace_id,auth_issuer,auth_subject));
CREATE TABLE analytics_v2.creators (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES analytics_v2.workspaces(id), display_name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(workspace_id,id));
CREATE TABLE analytics_v2.source_policy_versions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), provider TEXT NOT NULL, access_basis TEXT NOT NULL, policy_version TEXT NOT NULL,
 allowed_operations JSONB NOT NULL CHECK(jsonb_typeof(allowed_operations)='array'), retention_days INTEGER CHECK(retention_days>0),
 effective_at TIMESTAMPTZ NOT NULL, reviewed_at TIMESTAMPTZ NOT NULL, reference TEXT NOT NULL CHECK(length(reference)>0),
 UNIQUE(provider,access_basis,policy_version), UNIQUE(id,provider,access_basis)
);
CREATE FUNCTION analytics_v2.reject_policy_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Source policy versions are immutable'; END $$;
CREATE TRIGGER immutable_policy BEFORE UPDATE OR DELETE ON analytics_v2.source_policy_versions FOR EACH ROW EXECUTE FUNCTION analytics_v2.reject_policy_mutation();
CREATE TABLE analytics_v2.platform_accounts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, creator_id UUID NOT NULL,
 platform TEXT NOT NULL CHECK(platform IN ('tiktok','youtube')), external_account_id VARCHAR(512), current_handle VARCHAR(512),
 identity_status TEXT NOT NULL CHECK(identity_status IN ('handle_only','verified')), lookup_locator VARCHAR(4096),
 display_name TEXT, avatar_url VARCHAR(4096), is_verified BOOLEAN, legacy_metadata JSONB NOT NULL DEFAULT '{}',
 source_provider TEXT, access_basis TEXT, policy_version UUID, metadata_fetched_at TIMESTAMPTZ, metadata_expires_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ DEFAULT now(), CHECK(identity_status<>'verified' OR external_account_id IS NOT NULL),
 FOREIGN KEY(workspace_id,creator_id) REFERENCES analytics_v2.creators(workspace_id,id),
 FOREIGN KEY(policy_version,source_provider,access_basis) REFERENCES analytics_v2.source_policy_versions(id,provider,access_basis) MATCH FULL,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,id,platform), UNIQUE(workspace_id,creator_id,id)
);
CREATE UNIQUE INDEX account_external_identity ON analytics_v2.platform_accounts(workspace_id,platform,external_account_id) WHERE external_account_id IS NOT NULL;
CREATE UNIQUE INDEX account_current_handle ON analytics_v2.platform_accounts(workspace_id,platform,current_handle) WHERE current_handle IS NOT NULL;
CREATE TABLE analytics_v2.publications (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, creator_id UUID NOT NULL, account_id UUID NOT NULL,
 platform TEXT NOT NULL CHECK(platform IN ('tiktok','youtube')), external_publication_id VARCHAR(512) NOT NULL,
 title TEXT CHECK(length(title)<=100000), description TEXT CHECK(length(description)<=100000), published_at TIMESTAMPTZ,
 duration_ms BIGINT CHECK(duration_ms>=0), thumbnail_url VARCHAR(4096), canonical_url VARCHAR(4096),
 content_format TEXT NOT NULL DEFAULT 'unknown', format_source TEXT NOT NULL DEFAULT 'unknown', availability TEXT NOT NULL DEFAULT 'unknown' CHECK(availability IN ('available','unavailable','unknown')),
 last_seen_at TIMESTAMPTZ, metadata_fetched_at TIMESTAMPTZ, metadata_expires_at TIMESTAMPTZ,
 source_provider TEXT NOT NULL, source_api_version TEXT, access_basis TEXT NOT NULL, policy_version UUID NOT NULL,
 legacy_metadata JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT now(),
 FOREIGN KEY(workspace_id,account_id,platform) REFERENCES analytics_v2.platform_accounts(workspace_id,id,platform),
 FOREIGN KEY(workspace_id,creator_id,account_id) REFERENCES analytics_v2.platform_accounts(workspace_id,creator_id,id),
 FOREIGN KEY(policy_version,source_provider,access_basis) REFERENCES analytics_v2.source_policy_versions(id,provider,access_basis),
 UNIQUE(workspace_id,platform,external_publication_id), UNIQUE(workspace_id,id), UNIQUE(workspace_id,creator_id,id), UNIQUE(workspace_id,account_id,id)
);
CREATE TABLE analytics_v2.content_groups (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, creator_id UUID NOT NULL, name TEXT NOT NULL, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), FOREIGN KEY(workspace_id,creator_id) REFERENCES analytics_v2.creators(workspace_id,id), UNIQUE(workspace_id,creator_id,id));
CREATE TABLE analytics_v2.content_group_items (workspace_id UUID NOT NULL, creator_id UUID NOT NULL, content_group_id UUID NOT NULL, publication_id UUID NOT NULL, matched_by TEXT NOT NULL, matched_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,publication_id), FOREIGN KEY(workspace_id,creator_id,content_group_id) REFERENCES analytics_v2.content_groups(workspace_id,creator_id,id), FOREIGN KEY(workspace_id,creator_id,publication_id) REFERENCES analytics_v2.publications(workspace_id,creator_id,id));
CREATE TABLE analytics_v2.ingestion_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, account_id UUID NOT NULL, provider TEXT NOT NULL,
 source TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('legacy_import','sync','refresh','backfill')), status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','success','partial','failed','cancelled')),
 started_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ, request_count BIGINT NOT NULL DEFAULT 0 CHECK(request_count>=0), quota_units BIGINT CHECK(quota_units>=0), succeeded_count BIGINT NOT NULL DEFAULT 0 CHECK(succeeded_count>=0), failed_count BIGINT NOT NULL DEFAULT 0 CHECK(failed_count>=0), error_code TEXT,
 policy_version UUID NOT NULL, access_basis TEXT NOT NULL,
 FOREIGN KEY(workspace_id,account_id) REFERENCES analytics_v2.platform_accounts(workspace_id,id), FOREIGN KEY(policy_version,provider,access_basis) REFERENCES analytics_v2.source_policy_versions(id,provider,access_basis),
 UNIQUE(workspace_id,account_id,id), UNIQUE(workspace_id,account_id,id,mode,provider,access_basis,policy_version)
);
-- Every supported metric must have an explicit quality status; no unknown keys.
CREATE FUNCTION analytics_v2.valid_metrics(values_json JSONB, statuses JSONB, imported BOOLEAN) RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE metric TEXT; quality TEXT; val JSONB;
BEGIN
 IF jsonb_typeof(statuses) <> 'object' OR statuses IS NULL THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(values_json)) <> (SELECT count(*) FROM jsonb_object_keys(statuses)) THEN RETURN false; END IF;
 FOR metric,val IN SELECT * FROM jsonb_each(values_json) LOOP
  quality := statuses->>metric;
  IF quality IS NULL THEN RETURN false; END IF;
  IF quality IN ('exact','rounded') THEN IF val='null'::jsonb THEN RETURN false; END IF;
  ELSIF quality IN ('hidden','unsupported','not_returned') THEN IF val<>'null'::jsonb THEN RETURN false; END IF;
  ELSIF quality='legacy_unknown' THEN IF NOT imported THEN RETURN false; END IF;
  ELSE RETURN false;
  END IF;
 END LOOP;
 RETURN true;
END $$;
CREATE TABLE analytics_v2.account_observations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, account_id UUID NOT NULL, ingestion_run_id UUID NOT NULL, run_mode TEXT NOT NULL, observation_key VARCHAR(512) NOT NULL, observed_at TIMESTAMPTZ NOT NULL, fetched_at TIMESTAMPTZ NOT NULL, record_date DATE, observation_time_basis TEXT NOT NULL CHECK(observation_time_basis IN ('source','fetched_at','legacy')), source_provider TEXT NOT NULL, source_api_version TEXT, access_basis TEXT NOT NULL, policy_version UUID NOT NULL, expires_at TIMESTAMPTZ, metric_status JSONB NOT NULL, metric_definitions JSONB NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(metric_definitions)='object'),
 audience_kind TEXT NOT NULL CHECK(audience_kind IN ('followers','subscribers')),
 audience_count BIGINT CHECK(audience_count>=0),
 views_count BIGINT CHECK(views_count>=0),
 likes_count BIGINT CHECK(likes_count>=0),
 publications_count BIGINT CHECK(publications_count>=0),
 FOREIGN KEY(workspace_id,account_id,ingestion_run_id,run_mode,source_provider,access_basis,policy_version) REFERENCES analytics_v2.ingestion_runs(workspace_id,account_id,id,mode,provider,access_basis,policy_version),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,account_id,ingestion_run_id,observation_key),
 CHECK(analytics_v2.valid_metrics(jsonb_build_object('audience_count',audience_count,'views_count',views_count,'likes_count',likes_count,'publications_count',publications_count),metric_status,run_mode='legacy_import'))
);
CREATE INDEX account_observations_latest ON analytics_v2.account_observations(workspace_id,account_id,observed_at DESC,id DESC);
CREATE INDEX account_observations_expiry ON analytics_v2.account_observations(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE analytics_v2.publication_observations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, account_id UUID NOT NULL, publication_id UUID NOT NULL, ingestion_run_id UUID NOT NULL, run_mode TEXT NOT NULL, observation_key VARCHAR(512) NOT NULL, observed_at TIMESTAMPTZ NOT NULL, fetched_at TIMESTAMPTZ NOT NULL, record_date DATE, observation_time_basis TEXT NOT NULL CHECK(observation_time_basis IN ('source','fetched_at','legacy')), source_provider TEXT NOT NULL, source_api_version TEXT, access_basis TEXT NOT NULL, policy_version UUID NOT NULL, expires_at TIMESTAMPTZ, metric_status JSONB NOT NULL, metric_definitions JSONB NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(metric_definitions)='object'),
 views_count BIGINT CHECK(views_count>=0),
 likes_count BIGINT CHECK(likes_count>=0),
 comments_count BIGINT CHECK(comments_count>=0),
 shares_count BIGINT CHECK(shares_count>=0),
 saves_count BIGINT CHECK(saves_count>=0),
 FOREIGN KEY(workspace_id,account_id,ingestion_run_id,run_mode,source_provider,access_basis,policy_version) REFERENCES analytics_v2.ingestion_runs(workspace_id,account_id,id,mode,provider,access_basis,policy_version),
 FOREIGN KEY(workspace_id,account_id,publication_id) REFERENCES analytics_v2.publications(workspace_id,account_id,id),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,publication_id,ingestion_run_id,observation_key),
 CHECK(analytics_v2.valid_metrics(jsonb_build_object('views_count',views_count,'likes_count',likes_count,'comments_count',comments_count,'shares_count',shares_count,'saves_count',saves_count),metric_status,run_mode='legacy_import'))
);
CREATE INDEX publication_observations_latest ON analytics_v2.publication_observations(workspace_id,publication_id,observed_at DESC,id DESC);
CREATE INDEX publication_observations_expiry ON analytics_v2.publication_observations(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE analytics_v2.account_sync_state (workspace_id UUID NOT NULL, account_id UUID NOT NULL, provider TEXT NOT NULL, active_run_id UUID, lease_token UUID, lease_expires_at TIMESTAMPTZ, last_success_at TIMESTAMPTZ, next_due_at TIMESTAMPTZ, cursor JSONB NOT NULL DEFAULT '{}' CHECK(pg_column_size(cursor)<=65536), cursor_version INTEGER NOT NULL DEFAULT 1 CHECK(cursor_version>0), PRIMARY KEY(workspace_id,account_id,provider), FOREIGN KEY(workspace_id,account_id) REFERENCES analytics_v2.platform_accounts(workspace_id,id), FOREIGN KEY(workspace_id,account_id,active_run_id) REFERENCES analytics_v2.ingestion_runs(workspace_id,account_id,id));
CREATE TABLE analytics_v2.legacy_mappings (workspace_id UUID NOT NULL REFERENCES analytics_v2.workspaces(id), source_instance TEXT NOT NULL, entity TEXT NOT NULL, legacy_id TEXT NOT NULL, target_id UUID NOT NULL, source_fingerprint TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(source_instance,entity,legacy_id), UNIQUE(source_instance,entity,target_id));
CREATE TABLE analytics_v2.import_batches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES analytics_v2.workspaces(id), source_instance TEXT NOT NULL, backup_sha256 TEXT NOT NULL, high_water_ids JSONB NOT NULL DEFAULT '{}', progress JSONB NOT NULL DEFAULT '{}', rejected_count BIGINT NOT NULL DEFAULT 0 CHECK(rejected_count>=0), status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','complete','failed')), started_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ, UNIQUE(source_instance,backup_sha256));
CREATE TABLE analytics_v2.writer_ownership (workspace_id UUID NOT NULL, account_id UUID NOT NULL, writer TEXT NOT NULL CHECK(writer IN ('legacy','v2','paused')), provider TEXT, lease_token UUID, lease_expires_at TIMESTAMPTZ, checkpoint JSONB NOT NULL DEFAULT '{}', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,account_id), FOREIGN KEY(workspace_id,account_id) REFERENCES analytics_v2.platform_accounts(workspace_id,id));
CREATE INDEX publications_account_published ON analytics_v2.publications(workspace_id,account_id,published_at DESC,id);
CREATE INDEX ingestion_runs_account_started ON analytics_v2.ingestion_runs(workspace_id,account_id,started_at DESC);
CREATE INDEX content_group_items_group ON analytics_v2.content_group_items(workspace_id,content_group_id);

-- Polymorphic legacy references are restricted to known target tables and tenant.
CREATE FUNCTION analytics_v2.validate_legacy_target() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_table TEXT; found_target BOOLEAN;
BEGIN
 target_table := CASE NEW.entity WHEN 'channels' THEN 'platform_accounts' WHEN 'videos' THEN 'publications' WHEN 'channel_daily_stats' THEN 'account_observations' WHEN 'video_stats' THEN 'publication_observations' WHEN 'creators' THEN 'creators' WHEN 'workspaces' THEN 'workspaces' END;
 IF target_table IS NULL THEN RAISE EXCEPTION 'Unknown legacy mapping entity'; END IF;
 IF target_table='workspaces' THEN found_target := NEW.target_id=NEW.workspace_id;
 ELSE EXECUTE format('SELECT EXISTS(SELECT 1 FROM analytics_v2.%I WHERE workspace_id=$1 AND id=$2)',target_table) INTO found_target USING NEW.workspace_id,NEW.target_id;
 END IF;
 IF NOT found_target THEN RAISE EXCEPTION 'Legacy mapping target does not exist in workspace'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER legacy_target_tenant BEFORE INSERT OR UPDATE ON analytics_v2.legacy_mappings FOR EACH ROW EXECUTE FUNCTION analytics_v2.validate_legacy_target();

-- Metric definitions bootstrap (20261216010000).
-- Version metric semantics explicitly without changing the applied foundation.
CREATE FUNCTION analytics_v2.valid_metric_definitions(definitions JSONB, statuses JSONB) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE metric TEXT; definition JSONB;
BEGIN
 IF definitions IS NULL OR jsonb_typeof(definitions)<>'object' OR statuses IS NULL OR jsonb_typeof(statuses)<>'object' THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(definitions)) <> (SELECT count(*) FROM jsonb_object_keys(statuses)) THEN RETURN false; END IF;
 FOR metric,definition IN SELECT * FROM jsonb_each(definitions) LOOP
  IF NOT statuses ? metric OR definition <> '"v1"'::jsonb THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;
ALTER TABLE analytics_v2.account_observations ALTER COLUMN metric_definitions SET DEFAULT '{"audience_count":"v1","views_count":"v1","likes_count":"v1","publications_count":"v1"}'::jsonb;
UPDATE analytics_v2.account_observations SET metric_definitions='{"audience_count":"v1","views_count":"v1","likes_count":"v1","publications_count":"v1"}'::jsonb WHERE metric_definitions='{}'::jsonb;
ALTER TABLE analytics_v2.account_observations ADD CONSTRAINT account_observations_metric_definitions_supported CHECK(analytics_v2.valid_metric_definitions(metric_definitions,metric_status));
ALTER TABLE analytics_v2.publication_observations ALTER COLUMN metric_definitions SET DEFAULT '{"views_count":"v1","likes_count":"v1","comments_count":"v1","shares_count":"v1","saves_count":"v1"}'::jsonb;
UPDATE analytics_v2.publication_observations SET metric_definitions='{"views_count":"v1","likes_count":"v1","comments_count":"v1","shares_count":"v1","saves_count":"v1"}'::jsonb WHERE metric_definitions='{}'::jsonb;
ALTER TABLE analytics_v2.publication_observations ADD CONSTRAINT publication_observations_metric_definitions_supported CHECK(analytics_v2.valid_metric_definitions(metric_definitions,metric_status));

-- Preserve immutable prior values of legacy rows updated during a drained handoff.
CREATE TABLE analytics_v2.legacy_observation_revisions (
 workspace_id UUID NOT NULL REFERENCES analytics_v2.workspaces(id),
 source_instance TEXT NOT NULL, entity TEXT NOT NULL,
 legacy_id TEXT NOT NULL, account_observation_id UUID, publication_observation_id UUID,
 source_fingerprint TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,account_observation_id) REFERENCES analytics_v2.account_observations(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,publication_observation_id) REFERENCES analytics_v2.publication_observations(workspace_id,id) ON DELETE CASCADE,
 CHECK ((entity='channel_daily_stats' AND account_observation_id IS NOT NULL AND publication_observation_id IS NULL)
     OR (entity='video_stats' AND publication_observation_id IS NOT NULL AND account_observation_id IS NULL)),
 UNIQUE(source_instance,entity,legacy_id,account_observation_id),
 UNIQUE(source_instance,entity,legacy_id,publication_observation_id)
);
