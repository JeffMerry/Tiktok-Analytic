import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../services/syncTypes';
import { count, httpsUrl, type ApifyRunner, type Json } from './apify';

const SHORTCODE = /^[A-Za-z0-9_-]{5,40}$/;
// Free-plan prices (Dec 2026): a profile $0.0026, a post with details $0.0027. Caps add headroom for the actor start.
const PROFILE_CHARGE_USD = 0.02;
const POST_CHARGE_USD = 0.003;

function format(item: Json): string {
    if (item.productType === 'clips') return 'reel';
    if (item.type === 'Sidecar') return 'carousel';
    if (item.type === 'Video') return 'video';
    if (item.type === 'Image') return 'post';
    return 'unknown';
}

/** One item of apify/instagram-post-scraper. Views are plays (`videoPlayCount`); likes may be hidden (-1 → NULL). */
export function parseInstagramPost(item: Json): PostSnapshot {
    const published = Date.parse(item.timestamp);
    if (!SHORTCODE.test(item.shortCode ?? '') || !Number.isFinite(published)) {
        throw new SyncError('INVALID_UPSTREAM_DATA', 'Apify ส่งข้อมูลโพสต์ Instagram ไม่ครบ');
    }
    const duration = Number(item.videoDuration);
    return {
        postId: item.shortCode,
        format: format(item),
        caption: typeof item.caption === 'string' ? item.caption : null,
        url: `https://www.instagram.com/p/${item.shortCode}/`,
        thumbnailUrl: httpsUrl(item.displayUrl),
        duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
        publishedAt: new Date(published),
        views: count(item.videoPlayCount),
        likes: count(item.likesCount),
        comments: count(item.commentsCount),
        shares: null, // Not public on Instagram.
        saves: null,
        extra: { ...(count(item.videoViewCount) !== null ? { videoViews: count(item.videoViewCount) } : {}), ...(item.isPinned ? { pinned: true } : {}) },
    };
}

/** Public Instagram profile and newest posts through Apify's own scrapers (no Instagram login or token). */
export class InstagramCollector implements Collector {
    constructor(private apify: ApifyRunner, private postsPerRun = 12) {}

    async profile(handle: string): Promise<AccountProfile> {
        const items = await this.apify.run({ actor: 'apify/instagram-profile-scraper', input: { usernames: [handle] },
            maxChargeUsd: PROFILE_CHARGE_USD, timeoutSecs: 120 });
        const profile = items.find(item => String(item.username ?? '').toLowerCase() === handle);
        if (!profile || profile.error) throw new SyncError('ACCOUNT_NOT_FOUND', 'ไม่พบบัญชี Instagram นี้');
        if (profile.private) throw new SyncError('ACCOUNT_PRIVATE', 'บัญชี Instagram นี้เป็นบัญชีส่วนตัว');
        return {
            handle,
            platformId: typeof profile.id === 'string' && /^\d{1,30}$/.test(profile.id) ? profile.id : null,
            displayName: typeof profile.fullName === 'string' && profile.fullName ? profile.fullName : null,
            avatarUrl: httpsUrl(profile.profilePicUrlHD) ?? httpsUrl(profile.profilePicUrl),
            isVerified: profile.verified === true,
            followers: count(profile.followersCount),
            likes: null,
            postsCount: count(profile.postsCount),
            extra: { following: count(profile.followsCount) },
        };
    }

    /** Only the newest posts; older ones come from a backfill import, so there is never a next page. */
    async posts(handle: string, cursor: string): Promise<PostPage> {
        if (cursor !== '0') return { posts: [], nextCursor: null };
        const items = await this.apify.run({ actor: 'apify/instagram-post-scraper',
            input: { username: [handle], resultsLimit: this.postsPerRun, dataDetailLevel: 'detailedData', skipPinnedPosts: false },
            maxChargeUsd: 0.01 + this.postsPerRun * POST_CHARGE_USD, timeoutSecs: 240 });
        const own = items.filter(item => !item.error && String(item.ownerUsername ?? '').toLowerCase() === handle);
        return { posts: own.map(parseInstagramPost), nextCursor: null };
    }
}
