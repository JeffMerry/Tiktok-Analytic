import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../services/syncTypes';
import { count, httpsUrl, type ApifyRunner, type Json } from './apify';

type FetchText = (url: string) => Promise<{ status: number; url: string; body: string }>;

const POST_ID = /^\d{5,30}$/;
// Free-plan price (Dec 2026): $0.005 a post plus $0.001 to start the actor.
const POST_CHARGE_USD = 0.0055;

/**
 * Public page URL. A numeric handle is a page ID: the /p/<name>-<id>/ form serves the public page,
 * while facebook.com/<id> redirects anonymous visitors to the login page.
 */
export function facebookPageUrl(handle: string): string {
    return /^\d{5,30}$/.test(handle) ? `https://www.facebook.com/p/page-${handle}/` : `https://www.facebook.com/${handle}/`;
}

function decode(text: string): string {
    return text.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
        .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function meta(html: string, property: string): string | null {
    const match = new RegExp(`<meta[^>]+(?:property|name)="${property}"[^>]+content="([^"]*)"`, 'i').exec(html);
    return match ? decode(match[1]) : null;
}

function number(text: string | undefined): number | null {
    return text ? count(text.replace(/[,.\s]/g, '')) : null;
}

/** Name, picture and exact follower count from the page's public link-preview tags (English or Thai). */
export function parsePageMeta(html: string) {
    const description = meta(html, 'og:description') ?? meta(html, 'description') ?? '';
    const followers = number(/([\d][\d,.]*)\s+followers/i.exec(description)?.[1] ?? /ผู้ติดตาม\s+([\d][\d,.]*)\s*คน/.exec(description)?.[1]);
    const talking = number(/([\d][\d,.]*)\s+talking about this/i.exec(description)?.[1] ?? /([\d][\d,.]*)\s*คนกำลังพูดถึง/.exec(description)?.[1]);
    return { name: meta(html, 'og:title'), image: httpsUrl(meta(html, 'og:image')), followers, talkingAbout: talking };
}

/** One item of apify/facebook-posts-scraper. `likes` is all reactions; the split per reaction goes to extra. */
export function parseFacebookPost(item: Json): PostSnapshot {
    const published = Date.parse(item.time);
    if (!POST_ID.test(String(item.postId ?? '')) || !Number.isFinite(published)) {
        throw new SyncError('INVALID_UPSTREAM_DATA', 'Apify ส่งข้อมูลโพสต์ Facebook ไม่ครบ');
    }
    const reactions = Object.fromEntries(['Like', 'Love', 'Haha', 'Wow', 'Sad', 'Angry', 'Care']
        .map(name => [name.toLowerCase(), count(item[`reaction${name}Count`])]).filter(([, value]) => value !== null));
    const media = Array.isArray(item.media) ? item.media[0] : null;
    const isVideo = item.isVideo === true || item.isVideo === 'True';
    return {
        postId: String(item.postId),
        format: /\/reel\//.test(String(item.url)) ? 'reel' : isVideo ? 'video' : 'post',
        caption: typeof item.text === 'string' ? item.text : null,
        url: httpsUrl(item.topLevelUrl) ?? httpsUrl(item.url),
        thumbnailUrl: httpsUrl(media?.thumbnail) ?? httpsUrl(media?.thumbnailImage?.uri),
        duration: null,
        publishedAt: new Date(published),
        views: count(item.viewsCount),
        likes: count(item.likes),
        // The actor leaves `comments` out when a post has none.
        comments: count(item.comments) ?? (item.comments === undefined ? 0 : null),
        shares: count(item.shares),
        saves: null,
        extra: { reactions, ...(count(item.videoPostViewCount) !== null ? { videoViews: count(item.videoPostViewCount) } : {}) },
    };
}

async function fetchPublicPage(url: string) {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    return { status: response.status, url: response.url, body: await response.text() };
}

/**
 * Facebook page: followers from the public page itself (free, one request a day), newest posts through Apify.
 * A page that cannot be read leaves followers NULL for the day; the posts are still saved.
 */
export class FacebookCollector implements Collector {
    constructor(private apify: ApifyRunner, private postsPerRun = 6, private fetchText: FetchText = fetchPublicPage) {}

    async profile(handle: string): Promise<AccountProfile> {
        const platformId = /^\d{5,30}$/.test(handle) ? handle : null;
        let page;
        try {
            const response = await this.fetchText(facebookPageUrl(handle));
            page = response.status === 200 && !/\/login\b/.test(response.url) ? parsePageMeta(response.body) : null;
        } catch { page = null; }
        if (!page || page.followers === null) {
            return { handle, platformId, displayName: null, avatarUrl: null, isVerified: false, followers: null, likes: null, postsCount: null,
                fallback: 'อ่านยอดผู้ติดตามจากหน้าเพจ Facebook ไม่ได้วันนี้ บันทึกเฉพาะโพสต์' };
        }
        return {
            handle, platformId, displayName: page.name, avatarUrl: page.image, isVerified: false,
            followers: page.followers, likes: null, postsCount: null, // Facebook shows no public post count.
            extra: page.talkingAbout === null ? {} : { talkingAbout: page.talkingAbout },
        };
    }

    async posts(handle: string, cursor: string): Promise<PostPage> {
        if (cursor !== '0') return { posts: [], nextCursor: null };
        const items = await this.apify.run({ actor: 'apify/facebook-posts-scraper',
            input: { startUrls: [{ url: facebookPageUrl(handle) }], resultsLimit: this.postsPerRun, captionText: false },
            maxChargeUsd: 0.01 + this.postsPerRun * POST_CHARGE_USD, timeoutSecs: 240 });
        return { posts: items.filter(item => !item.error).map(parseFacebookPost), nextCursor: null };
    }
}
