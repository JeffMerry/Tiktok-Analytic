-- TikTok signs image links for about two days. A resized copy is kept in Supabase Storage and served from there.
-- stored_cover_url: public URL of the copy. cover_failed_url: the TikTok link that could not be fetched; the post is
-- retried once sync stores a different (fresh) link.
ALTER TABLE social.posts
    ADD COLUMN IF NOT EXISTS stored_cover_url TEXT,
    ADD COLUMN IF NOT EXISTS cover_failed_url TEXT;
-- Avatars can change, so the copy is refreshed once per Bangkok day.
ALTER TABLE social.accounts
    ADD COLUMN IF NOT EXISTS stored_avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS avatar_stored_on DATE;
