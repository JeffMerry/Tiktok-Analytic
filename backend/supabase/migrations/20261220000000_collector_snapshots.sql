-- Add collector storage without changing the legacy public tables.
ALTER TABLE analytics_v2.publications ADD COLUMN IF NOT EXISTS published_date DATE;

CREATE UNIQUE INDEX IF NOT EXISTS collector_daily_account
 ON analytics_v2.account_observations(workspace_id,account_id,record_date)
 WHERE observation_key='collector-daily';
CREATE UNIQUE INDEX IF NOT EXISTS collector_daily_publication
 ON analytics_v2.publication_observations(workspace_id,publication_id,record_date)
 WHERE observation_key='collector-daily';

CREATE TABLE IF NOT EXISTS analytics_v2.collector_schedule_days (
 workspace_id UUID NOT NULL,
 account_id UUID NOT NULL,
 record_date DATE NOT NULL,
 discovered_at TIMESTAMPTZ,
 blocked_code TEXT CHECK (blocked_code IN ('ACCESS_DENIED','RATE_LIMIT')),
 PRIMARY KEY(workspace_id,account_id,record_date),
 FOREIGN KEY(workspace_id,account_id) REFERENCES analytics_v2.platform_accounts(workspace_id,id)
);
ALTER TABLE analytics_v2.collector_schedule_days ADD COLUMN IF NOT EXISTS old_videos_completed_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION analytics_v2.valid_metrics(values_json JSONB, statuses JSONB, imported BOOLEAN)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE metric TEXT; quality TEXT; val JSONB;
BEGIN
 IF statuses IS NULL OR jsonb_typeof(statuses)<>'object' THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(values_json))<>(SELECT count(*) FROM jsonb_object_keys(statuses)) THEN RETURN false; END IF;
 FOR metric,val IN SELECT * FROM jsonb_each(values_json) LOOP
  quality := statuses->>metric;
  IF quality IN ('exact','rounded','precision_unknown') AND val<>'null'::jsonb
     OR quality IN ('hidden','unsupported','not_returned') AND val='null'::jsonb
     OR quality='legacy_unknown' AND imported THEN CONTINUE; END IF;
  RETURN false;
 END LOOP;
 RETURN true;
END
$$;
