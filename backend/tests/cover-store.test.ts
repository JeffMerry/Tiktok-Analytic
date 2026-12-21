import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { CoverStore, SupabaseBucket, resizeImage, type ImageBucket } from '../src/services/coverStore';
import { syncAllAccounts } from '../src/services/scheduler';
import { validateProductionConfig } from '../src/services/productionConfig';
import type { ProxyResponse } from '../src/services/imageProxy';
import { createDatabase } from './helpers/legacyFixture';

const jpeg = () => sharp({ create: { width: 720, height: 960, channels: 3, background: '#3a6' } }).jpeg().toBuffer();

class MemoryBucket implements ImageBucket {
    files = new Map<string, { size: number; cache: number }>();
    ensured = 0;
    async ensure() { this.ensured++; }
    async put(path: string, body: Buffer, cache: number) {
        this.files.set(path, { size: body.byteLength, cache });
        return `https://ref.supabase.co/storage/v1/object/public/covers/${path}`;
    }
}

async function seed() {
    const { pg, query } = await createDatabase();
    await pg.exec(`INSERT INTO social.accounts(id, platform, platform_id, handle, avatar_url) VALUES
        (1, 'tiktok', '1', 'demo', 'https://p16-sign.tiktokcdn.com/avatar.jpeg?x-expires=1'),
        (2, 'youtube', 'UC1', 'ytchannel', 'https://yt3.ggpht.com/a.jpg');
        INSERT INTO social.posts(id, account_id, platform_post_id, thumbnail_url, last_seen_at) VALUES
        (10, 1, '7700000000000000001', 'https://p16-sign.tiktokcdn.com/fresh.jpeg', now()),
        (11, 1, '7700000000000000002', 'https://p16-sign.tiktokcdn.com/expired.jpeg', now() - interval '1 day'),
        (12, 2, 'yt-video-1', 'https://i.ytimg.com/vi/x/hqdefault.jpg', now());`);
    const image = await jpeg();
    const requested: string[] = [];
    const fetchImage = async (url: URL): Promise<ProxyResponse> => {
        requested.push(url.pathname);
        return url.pathname.includes('expired')
            ? { status: 403, headers: {}, data: Buffer.alloc(0) }
            : { status: 200, headers: { 'content-type': 'image/jpeg' }, data: image };
    };
    return { pg, query, fetchImage, requested };
}

test('covers and the avatar are resized into the bucket; expired links are skipped until sync stores a new one', async () => {
    const { pg, query, fetchImage, requested } = await seed();
    try {
        const bucket = new MemoryBucket();
        let now = new Date('2026-12-22T01:00:00Z');
        const store = new CoverStore(query, bucket, fetchImage, ['tiktokcdn.com'], () => now);
        assert.deepEqual(await store.run(), { covers: 1, failed: 1, avatars: 1 });
        assert.equal(bucket.ensured, 1);
        assert.deepEqual([...bucket.files.keys()].sort(), ['tiktok/7700000000000000001.webp', 'tiktok/avatars/1.webp']);
        assert.equal(bucket.files.get('tiktok/7700000000000000001.webp')?.cache, 31536000);
        assert.ok(bucket.files.get('tiktok/7700000000000000001.webp')!.size < 30000);
        assert.ok(!requested.some(path => path.includes('hqdefault')), 'YouTube thumbnails do not expire and are not copied');

        const rows = (await pg.query<{ id: number; stored_cover_url: string | null; cover_failed_url: string | null }>(
            'SELECT id, stored_cover_url, cover_failed_url FROM social.posts ORDER BY id')).rows;
        assert.equal(rows[0].stored_cover_url, 'https://ref.supabase.co/storage/v1/object/public/covers/tiktok/7700000000000000001.webp');
        assert.equal(rows[1].stored_cover_url, null);
        assert.equal(rows[1].cover_failed_url, 'https://p16-sign.tiktokcdn.com/expired.jpeg');
        const avatar = (await pg.query<{ stored_avatar_url: string }>('SELECT stored_avatar_url FROM social.accounts WHERE id=1')).rows[0];
        assert.equal(avatar.stored_avatar_url, 'https://ref.supabase.co/storage/v1/object/public/covers/tiktok/avatars/1.webp?v=2026-12-22');

        // Same day: nothing left to do, the expired link is not retried.
        requested.length = 0;
        assert.deepEqual(await store.run(), { covers: 0, failed: 0, avatars: 0 });
        assert.deepEqual(requested, []);

        // Sync stores a fresh link for the old clip; the next day the avatar is refreshed too.
        await pg.exec(`UPDATE social.posts SET thumbnail_url='https://p16-sign.tiktokcdn.com/renewed.jpeg' WHERE id=11`);
        now = new Date('2026-12-23T01:00:00Z');
        assert.deepEqual(await store.run(), { covers: 1, failed: 0, avatars: 1 });
    } finally { await pg.close(); }
});

test('the API serves the stored copy and falls back to the TikTok link', async () => {
    const { pg, query, fetchImage } = await seed();
    try {
        await new CoverStore(query, new MemoryBucket(), fetchImage, ['tiktokcdn.com']).run();
        const covers = (await pg.query<{ cover_url: string }>(`SELECT COALESCE(v.stored_cover_url, v.thumbnail_url) AS cover_url
            FROM social.posts v WHERE v.account_id=1 ORDER BY v.id`)).rows.map(row => row.cover_url);
        assert.deepEqual(covers, ['https://ref.supabase.co/storage/v1/object/public/covers/tiktok/7700000000000000001.webp',
            'https://p16-sign.tiktokcdn.com/expired.jpeg']);
    } finally { await pg.close(); }
});

test('a storage failure is logged and does not fail the daily sync', async () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (message: string) => { errors.push(message); };
    try {
        const query = (async (sql: string) => ({ rows: sql.includes('FROM social.accounts') ? [] : [] })) as never;
        await syncAllAccounts({}, query, { run: async () => { throw new Error('Cannot upload x (401)'); } });
        assert.deepEqual(errors, ['[Covers] Cannot upload x (401)']);
    } finally { console.error = original; }
});

test('Supabase bucket: creation tolerates an existing bucket and uploads send the service key and cache header', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const responses = [new Response('{"message":"The resource already exists"}', { status: 400 }), new Response('{}', { status: 200 })];
    const bucket = new SupabaseBucket('https://ref.supabase.co', 'service-key', 'covers',
        (async (url: string, init: RequestInit) => { calls.push({ url, init }); return responses.shift()!; }) as typeof fetch);
    await bucket.ensure();
    const url = await bucket.put('tiktok/1.webp', Buffer.from('x'), 60);
    assert.equal(url, 'https://ref.supabase.co/storage/v1/object/public/covers/tiktok/1.webp');
    assert.equal(calls[1].url, 'https://ref.supabase.co/storage/v1/object/covers/tiktok/1.webp');
    const headers = calls[1].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer service-key');
    assert.equal(headers['cache-control'], 'max-age=60');
    assert.equal(headers['x-upsert'], 'true');
});

test('resized covers are 240 px wide WebP; production needs URL and key together', async () => {
    const out = await resizeImage(await jpeg());
    const meta = await sharp(out).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 240, 320]);
    const env = { DATABASE_URL: 'postgres://db', ALLOWED_ORIGINS: 'https://dashboard.example-app.com', SYNC_SCHEDULER_MODE: 'internal',
        TRUST_PROXY_HOPS: '1', SYNC_API_TOKEN: 'k'.repeat(40), PUBLIC_API_URL: 'https://api.example-app.com/api',
        RAPIDAPI_KEY: 'key', RAPIDAPI_HOST: 'tiktok-scraper7.p.rapidapi.com' };
    assert.doesNotThrow(() => validateProductionConfig({ ...env, SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }));
    assert.throws(() => validateProductionConfig({ ...env, SUPABASE_SERVICE_ROLE_KEY: 'k' }), /together/);
    assert.throws(() => validateProductionConfig({ ...env, SUPABASE_URL: 'http://ref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }), /SUPABASE_URL/);
});
