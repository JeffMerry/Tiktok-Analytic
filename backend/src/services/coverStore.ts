import sharp from 'sharp';
import type { DatabaseQuery } from '../config/db';
import { download, followImage, imageHosts, rasterImage, type ProxyResponse } from './imageProxy';

/** The Supabase Storage calls that CoverStore needs. */
export interface ImageBucket {
    ensure(): Promise<void>;
    /** Uploads (or replaces) an object and returns its public URL. */
    put(path: string, body: Buffer, cacheSeconds: number): Promise<string>;
}

export class SupabaseBucket implements ImageBucket {
    constructor(private baseUrl: string, private serviceKey: string, private bucket = 'covers',
        private fetcher: typeof fetch = fetch) {}

    private headers(extra: Record<string, string> = {}) {
        return { Authorization: `Bearer ${this.serviceKey}`, apikey: this.serviceKey, ...extra };
    }

    async ensure() {
        const response = await this.fetcher(`${this.baseUrl}/storage/v1/bucket`, {
            method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ id: this.bucket, name: this.bucket, public: true, file_size_limit: 512 * 1024, allowed_mime_types: ['image/webp'] }),
        });
        if (response.ok) return;
        const text = await response.text();
        if (/already exists|Duplicate/i.test(text)) return;
        throw new Error(`Cannot create storage bucket (${response.status})`);
    }

    async put(path: string, body: Buffer, cacheSeconds: number) {
        const response = await this.fetcher(`${this.baseUrl}/storage/v1/object/${this.bucket}/${path}`, {
            method: 'POST', body: new Uint8Array(body),
            headers: this.headers({ 'Content-Type': 'image/webp', 'x-upsert': 'true', 'cache-control': `max-age=${cacheSeconds}` }),
        });
        if (!response.ok) throw new Error(`Cannot upload ${path} (${response.status})`);
        return `${this.baseUrl}/storage/v1/object/public/${this.bucket}/${path}`;
    }
}

/** 240 px wide WebP: the dashboard shows covers at 64–96 px, so this stays sharp on high-density screens at ~10 KB. */
export async function resizeImage(bytes: Buffer, width = 240) {
    return sharp(bytes).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();
}

type Fetch = (url: URL, signal?: AbortSignal) => Promise<ProxyResponse>;

/**
 * Copies TikTok covers and avatars into Supabase Storage after sync has stored fresh links.
 * Only links stored by sync are fetched, through the image proxy's host allowlist and address checks.
 */
export class CoverStore {
    private ready = false;

    constructor(private query: DatabaseQuery, private bucket: ImageBucket, private fetchImage: Fetch = download,
        private hosts = imageHosts(), private today = () => new Date()) {}

    private async image(url: string) {
        const response = await followImage(url, this.hosts, this.fetchImage);
        return rasterImage(response) ? resizeImage(response.data) : null;
    }

    async run(limit = 150) {
        if (!this.ready) { await this.bucket.ensure(); this.ready = true; }
        const result = { covers: 0, failed: 0, avatars: 0 };
        const date = this.today().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

        const accounts = await this.query<{ id: number; handle: string; avatar_url: string }>(`SELECT id, handle, avatar_url FROM social.accounts
            WHERE platform='tiktok' AND avatar_url IS NOT NULL AND avatar_stored_on IS DISTINCT FROM $1::date`, [date]);
        for (const account of accounts.rows) {
            const image = await this.image(account.avatar_url).catch(() => null);
            if (!image) continue;
            const url = await this.bucket.put(`tiktok/avatars/${account.id}.webp`, image, 86400);
            // The query string makes browsers fetch the new copy once a day.
            await this.query('UPDATE social.accounts SET stored_avatar_url=$2, avatar_stored_on=$3::date WHERE id=$1',
                [account.id, `${url}?v=${date}`, date]);
            result.avatars++;
        }

        const posts = await this.query<{ id: number; platform_post_id: string; thumbnail_url: string }>(`SELECT p.id, p.platform_post_id, p.thumbnail_url
            FROM social.posts p JOIN social.accounts a ON a.id = p.account_id
            WHERE a.platform='tiktok' AND p.stored_cover_url IS NULL AND p.thumbnail_url IS NOT NULL
              AND p.thumbnail_url IS DISTINCT FROM p.cover_failed_url
            ORDER BY p.last_seen_at DESC NULLS LAST, p.id DESC LIMIT $1`, [limit]);
        for (const post of posts.rows) {
            const image = await this.image(post.thumbnail_url).catch(() => null);
            if (!image) {
                // Usually an expired link; the next sync that returns this clip stores a new one.
                await this.query('UPDATE social.posts SET cover_failed_url=thumbnail_url WHERE id=$1', [post.id]);
                result.failed++;
                continue;
            }
            // A cover never changes, so the copy can be cached for a year.
            const url = await this.bucket.put(`tiktok/${post.platform_post_id}.webp`, image, 31536000);
            await this.query('UPDATE social.posts SET stored_cover_url=$2 WHERE id=$1', [post.id, url]);
            result.covers++;
        }
        return result;
    }
}
