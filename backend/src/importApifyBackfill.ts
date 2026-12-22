import { readFileSync } from 'fs';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

import type { Json } from './collectors/apify';
import { parseInstagramPost } from './collectors/instagram';
import { parseFacebookPost } from './collectors/facebook';
import { normalizeHandle } from './services/syncConfig';
import type { Platform, PostSnapshot } from './services/syncTypes';

const PARSERS: Partial<Record<Platform, { parse(item: Json): PostSnapshot; owns(item: Json, handle: string): boolean }>> = {
    instagram: { parse: parseInstagramPost, owns: (item, handle) => String(item.ownerUsername ?? '').toLowerCase() === handle },
    facebook: { parse: parseFacebookPost, owns: (item, handle) => !/^\d+$/.test(handle) || String(item.facebookId ?? item.user?.id ?? '') === handle },
};

/** Turns a downloaded Apify dataset into posts, skipping items that are errors, other accounts' posts or unreadable. */
export function backfillPosts(platform: Platform, handle: string, items: unknown): { posts: PostSnapshot[]; skipped: number } {
    const parser = PARSERS[platform];
    if (!parser) throw new Error('Only instagram and facebook datasets can be imported');
    if (!Array.isArray(items)) throw new Error('The file must hold a JSON array of Apify dataset items');
    const posts = new Map<string, PostSnapshot>();
    let skipped = 0;
    for (const item of items as Json[]) {
        try {
            if (item.error || !parser.owns(item, handle)) { skipped++; continue; }
            const post = parser.parse(item);
            posts.set(post.postId, post);
        } catch { skipped++; }
    }
    return { posts: [...posts.values()], skipped };
}

/**
 * npm run import:apify -- <instagram|facebook> <handle> <dataset.json>
 * Saves every post of a downloaded Apify dataset as one backfill run. Today's snapshot of each post is
 * written (or replaced), so import on the day the dataset was scraped.
 */
async function main() {
    const [platform, rawHandle, file] = process.argv.slice(2) as [Platform, string, string];
    if (!PARSERS[platform] || !rawHandle || !file) throw new Error('Usage: npm run import:apify -- <instagram|facebook> <handle> <dataset.json>');
    const handle = normalizeHandle(rawHandle, platform);
    const { posts, skipped } = backfillPosts(platform, handle, JSON.parse(readFileSync(file, 'utf8')));
    if (!posts.length) throw new Error('The file holds no posts of this account');
    const { default: db } = await import('./config/db');
    const { SyncStore } = await import('./services/syncStore');
    const store = new SyncStore(db, platform, 8);
    const run = await store.acquire(handle, 'backfill', 'backfill');
    if (!run) throw new Error('This account is busy; try again in a few minutes');
    let saved = 0;
    try {
        for (const post of posts) { await store.savePost(run.accountId, run.id, post); saved++; }
        await store.pageSaved(run.accountId, run.id);
        const finished = await store.finish(run.accountId, run.id);
        console.log(`[Import] ${platform}/${handle}: saved ${saved}, skipped ${skipped}, run ${finished.id} ${finished.status}`);
    } catch (error) {
        await store.finish(run.accountId, run.id, { code: 'IMPORT_FAILED', message: `นำเข้าได้ ${saved} โพสต์ก่อนเกิดข้อผิดพลาด` }).catch(() => undefined);
        throw error;
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`[Import] ${error instanceof Error ? error.message : 'failed'}`);
        process.exitCode = 1;
    });
}
