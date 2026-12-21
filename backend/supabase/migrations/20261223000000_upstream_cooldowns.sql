-- A data source that answered "too many requests" is left alone until blocked_until.
-- One row per source (for example tiktok_public), because such a block applies to the server's IP, not one account.
CREATE TABLE social.upstream_cooldowns (
    source        TEXT PRIMARY KEY,
    blocked_until TIMESTAMPTZ NOT NULL,
    strikes       INTEGER NOT NULL DEFAULT 0 CHECK (strikes >= 0),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
