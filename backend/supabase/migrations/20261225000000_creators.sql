-- A creator is one channel with an account on each platform. The dashboard shows one creator at a time.
-- An account without a creator is collected but not shown, so a new one can be checked before `npm run account:assign`.
CREATE TABLE social.creators (
    id          BIGSERIAL PRIMARY KEY,         -- the first one is shown by default
    slug        TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,49}$'),
    name        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE social.accounts ADD COLUMN creator_id BIGINT REFERENCES social.creators(id);

-- Accounts tracked before this migration belong to the first channel.
INSERT INTO social.creators (slug, name)
SELECT 'jjayallday', 'เจออเดย์' WHERE EXISTS (SELECT 1 FROM social.accounts WHERE platform = 'tiktok' AND handle = 'jjayallday');
UPDATE social.accounts SET creator_id = (SELECT id FROM social.creators WHERE slug = 'jjayallday')
WHERE (platform, handle) IN (('tiktok','jjayallday'), ('youtube','jjayallday'), ('instagram','jjay_allday'), ('facebook','61556256427964'));
