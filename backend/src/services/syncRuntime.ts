import db, { type DatabaseQuery } from '../config/db';
import { DatabaseCooldown } from './cooldown';
import { CoverStore, SupabaseBucket } from './coverStore';
import { TikwmProvider } from '../collectors/tiktok';
import { TikTokPublicCollector } from '../collectors/tiktokPublic';
import { TikTokFallbackCollector } from '../collectors/tiktokFallback';
import { YouTubeCollector } from '../collectors/youtube';
import { ApifyClient } from '../collectors/apify';
import { InstagramCollector } from '../collectors/instagram';
import { FacebookCollector } from '../collectors/facebook';
import { readSyncConfig, type SyncConfig } from './syncConfig';
import { apifySettings } from './apifySettings';
export { apifySettings };
import { SyncService } from './syncService';
import { SyncStore } from './syncStore';
import type { Platform } from './syncTypes';

const config = readSyncConfig();

/**
 * YouTube quota is about 2 units per 50 clips, so every daily run re-reads the whole channel
 * (up to 3000 clips) instead of rotating through older pages like TikTok.
 */
export function youtubeConfig(base: SyncConfig): SyncConfig {
    return { ...base, olderPages: 60, backfillPages: 60, delayMs: 0, olderRefreshHours: 1 };
}

/**
 * TIKTOK_COLLECTOR=rapidapi (default): exact counters from TikWM on RapidAPI, limited by the plan's quota.
 * TIKTOK_COLLECTOR=public: creator embed + yt-dlp, no RapidAPI; views, likes and followers are rounded.
 * TIKTOK_PUBLIC_FALLBACK=1 (with rapidapi): use the public collector only on days RapidAPI fails.
 */
export function tiktokCollector(env: NodeJS.ProcessEnv = process.env, query?: DatabaseQuery) {
    const choice = env.TIKTOK_COLLECTOR || 'rapidapi';
    const publicCollector = () => new TikTokPublicCollector(undefined, undefined, query ? new DatabaseCooldown(query, 'tiktok_public') : undefined);
    if (choice === 'public') return publicCollector();
    if (choice === 'rapidapi') return env.TIKTOK_PUBLIC_FALLBACK === '1' ? new TikTokFallbackCollector(new TikwmProvider(), publicCollector()) : new TikwmProvider();
    throw new Error('Invalid TIKTOK_COLLECTOR');
}

/**
 * Public TikTok: the newest clips every day, the whole profile at most once per TIKTOK_PUBLIC_FULL_SCAN_HOURS
 * (default weekly). It also spaces calls randomly, lists clips on a manual refresh at most every 6 hours,
 * and starts the daily run at a random minute within SYNC_START_JITTER_MINUTES (default 60).
 */
export function tiktokPublicConfig(base: SyncConfig, env: NodeJS.ProcessEnv = process.env): SyncConfig {
    const hours = env.TIKTOK_PUBLIC_FULL_SCAN_HOURS === undefined ? 168 : Number(env.TIKTOK_PUBLIC_FULL_SCAN_HOURS);
    if (!Number.isInteger(hours) || hours < 24 || hours > 720) throw new Error('Invalid TIKTOK_PUBLIC_FULL_SCAN_HOURS');
    return { ...base, olderPages: 1, backfillPages: 1, olderRefreshHours: hours,
        // 3–10 s between the profile page and the clip listing; yt-dlp spaces its own page requests.
        delayMs: 3000, delayJitterMs: 7000,
        manualPostsEveryHours: 6,
        startJitterMinutes: env.SYNC_START_JITTER_MINUTES === undefined ? 60 : base.startJitterMinutes };
}

/**
 * Instagram and Facebook through Apify: profile and newest posts once a day, no older-page scan
 * (older posts come from `npm run import:apify`). A lease of 8 minutes outlasts one actor run.
 */
export function apifyConfig(base: SyncConfig): SyncConfig {
    return { ...base, olderPages: 0, backfillPages: 0, delayMs: 0, olderRefreshHours: 24, manualPostsEveryHours: 6 };
}

function apifyServices(env: NodeJS.ProcessEnv): Partial<Record<Platform, SyncService>> {
    if (!env.APIFY_TOKEN) return {};
    const settings = apifySettings(env);
    const apify = new ApifyClient(env.APIFY_TOKEN, settings);
    return {
        instagram: new SyncService(new SyncStore(db, 'instagram', 8), new InstagramCollector(apify, settings.instagramPosts), apifyConfig(config)),
        facebook: new SyncService(new SyncStore(db, 'facebook', 8), new FacebookCollector(apify, settings.facebookPosts), apifyConfig(config)),
    };
}

/** One SyncService per platform that has a collector. */
export const syncServices: Partial<Record<Platform, SyncService>> = {
    tiktok: new SyncService(new SyncStore(db, 'tiktok'), tiktokCollector(process.env, db.query),
        process.env.TIKTOK_COLLECTOR === 'public' ? tiktokPublicConfig(config) : config),
    ...(process.env.YOUTUBE_API_KEY
        ? { youtube: new SyncService(new SyncStore(db, 'youtube'), new YouTubeCollector(process.env.YOUTUBE_API_KEY), youtubeConfig(config)) }
        : {}),
    ...apifyServices(process.env),
};

/** Copies TikTok covers into Supabase Storage after the daily sync; off unless SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set. */
export function coverStoreFromEnv(env: NodeJS.ProcessEnv = process.env, query: DatabaseQuery = db.query) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
    return new CoverStore(query, new SupabaseBucket(env.SUPABASE_URL.replace(/\/+$/, ''), env.SUPABASE_SERVICE_ROLE_KEY, env.COVER_BUCKET || 'covers'));
}
export const coverStore = coverStoreFromEnv();

/** The TikTok service behind the original /api/track and /api/sync routes. */
export const syncService = syncServices.tiktok!;
