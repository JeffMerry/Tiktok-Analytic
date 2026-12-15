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
