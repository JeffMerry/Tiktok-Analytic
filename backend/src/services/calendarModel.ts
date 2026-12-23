import type { Platform } from './syncTypes';
import { reportingDate } from './reporting';

/** One post on one platform, with its latest counters; NULL means the platform did not report the value. */
export interface CalendarPost {
    account_id: string | number; platform: Platform; handle: string; post_id: string; format: string;
    caption: string | null; url: string | null; cover_url: string | null; cover_stored: boolean;
    duration_sec: number | null; published_at: Date;
    views: string | number | null; likes: string | number | null; comments: string | number | null;
    shares: string | number | null; saves: string | number | null; engagement_rate: string | null; measured_at: Date | null;
}

const MINUTE = 60_000;
/** The same clip is normally posted everywhere within minutes; a day leaves room for a late cross-post. */
const CAPTION_WINDOW = 24 * 60 * MINUTE;
const CLOSE_WINDOW = 30 * MINUTE;
/** Platforms re-encode a clip, so its reported length differs by a second or two. */
const DURATION_TOLERANCE = 3;

/** Captions differ between platforms in tags and mentions, so only the opening words are compared. */
export const captionKey = (caption: string | null) => (caption ?? '').normalize('NFC')
    .replace(/[#@][^\s#@]+/gu, '').replace(/[^\p{L}\p{M}\p{N}]/gu, '').toLowerCase().slice(0, 20);

function sameClip(post: CalendarPost, other: CalendarPost): boolean {
    const apart = Math.abs(post.published_at.getTime() - other.published_at.getTime());
    const timed = post.duration_sec !== null && other.duration_sec !== null;
    const sameLength = timed && Math.abs(post.duration_sec! - other.duration_sec!) <= DURATION_TOLERANCE;
    if (timed && !sameLength) return false;
    const key = captionKey(post.caption), otherKey = captionKey(other.caption);
    if (key !== '' && key === otherKey) return apart <= CAPTION_WINDOW;
    // Posted almost together: the same length is enough, or a short caption that one platform follows with a name or tag.
    const [short, long] = key.length <= otherKey.length ? [key, otherKey] : [otherKey, key];
    return apart <= CLOSE_WINDOW && (sameLength || (short.length >= 8 && long.startsWith(short)));
}

/**
 * Groups posts of the same clip across accounts. A clip holds at most one post per account, and a post joins the clip
 * published closest to it. Posts that match nothing stay clips of their own: a wrong merge would hide a post.
 */
export function groupClips(posts: CalendarPost[]): CalendarPost[][] {
    const clips: CalendarPost[][] = [];
    for (const post of [...posts].sort((a, b) => a.published_at.getTime() - b.published_at.getTime())) {
        // Sorted by time, so later clips are nearer; anything older than the window can no longer match.
        let match: CalendarPost[] | undefined;
        for (let i = clips.length - 1; i >= 0; i--) {
            if (post.published_at.getTime() - clips[i][0].published_at.getTime() > CAPTION_WINDOW) break;
            if (clips[i].every(other => other.account_id !== post.account_id) && clips[i].some(other => sameClip(post, other))) { match = clips[i]; break; }
        }
        if (match) match.push(post); else clips.push([post]);
    }
    return clips;
}

const DAY = 24 * 60 * MINUTE;
/** How far back a post's normal level is read, and how few posts are too few to call anything normal. */
export const TYPICAL_DAYS = 90;
const TYPICAL_MIN_POSTS = 10;

/**
 * How many times the median views of its account's posts from the 90 days before it a post has reached. Views are
 * lifetime totals, so the earlier posts have had longer to collect them: a new post is never flattered by this.
 */
export function typicalRatio(post: CalendarPost, posts: CalendarPost[]): number | null {
    if (post.views === null) return null;
    const time = post.published_at.getTime();
    const earlier = posts.filter(other => other.account_id === post.account_id && other.views !== null
        && other.published_at.getTime() < time && other.published_at.getTime() >= time - TYPICAL_DAYS * DAY)
        .map(other => Number(other.views)).sort((a, b) => a - b);
    if (earlier.length < TYPICAL_MIN_POSTS) return null;
    const median = (earlier[(earlier.length - 1) >> 1] + earlier[earlier.length >> 1]) / 2;
    return median > 0 ? Math.round(Number(post.views) / median * 10) / 10 : null;
}

/** Views of a clip per platform; NULL where the platform reported none. */
export function platformViews(posts: Pick<CalendarPost, 'platform' | 'views'>[]): Partial<Record<Platform, string | null>> {
    const views: Partial<Record<Platform, string | null>> = {};
    for (const post of posts) {
        const before = views[post.platform] ?? null;
        views[post.platform] = post.views === null ? before : (BigInt(before ?? 0) + BigInt(post.views)).toString();
    }
    return views;
}

const COVER_ORDER: Platform[] = ['youtube', 'tiktok', 'instagram', 'facebook'];

/** A clip's cover links, most durable first: our own copy, then YouTube's permanent links; the other platforms' links expire. */
export const clipCovers = (posts: CalendarPost[]) => posts.filter(post => post.cover_url).sort((a, b) =>
    Number(b.cover_stored) - Number(a.cover_stored) || COVER_ORDER.indexOf(a.platform) - COVER_ORDER.indexOf(b.platform)).map(post => post.cover_url!);

export const postLink = (post: CalendarPost) => post.url ?? (post.platform === 'tiktok' ? `https://www.tiktok.com/@${post.handle}/video/${post.post_id}` : null);

/** A clip as the calendar shows it, dated by its first post. */
export function describeClip(posts: CalendarPost[], order: readonly Platform[], all: CalendarPost[]) {
    const first = posts[0];
    return {
        id: `${first.platform}-${first.post_id}`, date: reportingDate(first.published_at), published_at: first.published_at,
        caption: posts.find(post => post.caption)?.caption ?? null,
        duration_sec: posts.find(post => post.duration_sec !== null)?.duration_sec ?? null,
        covers: clipCovers(posts),
        posts: [...posts].sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform)).map(post => ({
            account_id: post.account_id, platform: post.platform, handle: post.handle, post_id: post.post_id, format: post.format,
            url: postLink(post),
            published_at: post.published_at, views: post.views, likes: post.likes, comments: post.comments,
            shares: post.shares, saves: post.saves, engagement_rate: post.engagement_rate, measured_at: post.measured_at,
            typical_ratio: typicalRatio(post, all),
        })),
    };
}
