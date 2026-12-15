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
