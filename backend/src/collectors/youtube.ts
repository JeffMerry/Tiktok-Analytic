import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../services/syncTypes';

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const UPLOADS_ID = /^UU[A-Za-z0-9_-]{22}$/;

/** YouTube counters arrive as decimal strings; a missing counter is hidden or not returned, never zero. */
function counter(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งตัวเลขที่อ่านไม่ได้');
    }
    return Number(value);
}

/** ISO 8601 duration such as PT1H2M3S, to seconds. Live streams without a duration give null. */
export function durationSeconds(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
    if (!match) return null;
    const [, d = '0', h = '0', m = '0', s = '0'] = match;
    return ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60 + Number(s);
}

function thumbnail(thumbnails: Json | undefined): string | null {
    const url = thumbnails?.medium?.url ?? thumbnails?.high?.url ?? thumbnails?.default?.url;
    return typeof url === 'string' && url.startsWith('https://') ? url : null;
}

export function parseVideo(item: Json): PostSnapshot {
    const published = Date.parse(item.snippet?.publishedAt);
    if (!VIDEO_ID.test(item.id ?? '') || typeof item.snippet?.title !== 'string' || !Number.isFinite(published)) {
        throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งข้อมูลคลิปไม่ครบ');
    }
    return {
        postId: item.id,
        format: 'video',
        caption: item.snippet.title,
        url: 'https://www.youtube.com/watch?v=' + item.id,
        thumbnailUrl: thumbnail(item.snippet.thumbnails),
        duration: durationSeconds(item.contentDetails?.duration),
        publishedAt: new Date(published),
        views: counter(item.statistics?.viewCount),
        likes: counter(item.statistics?.likeCount),
        comments: counter(item.statistics?.commentCount),
        shares: null, // The public Data API does not report shares or saves.
        saves: null,
    };
}

/** Public channel and video statistics from the YouTube Data API v3 (API key, no OAuth). */
export class YouTubeCollector implements Collector {
    private channels = new Map<string, { id: string; uploads: string }>();

    constructor(private apiKey: string, private fetcher: Fetch = (url, init) => fetch(url, init)) {
        if (!/^[A-Za-z0-9_-]{20,100}$/.test(apiKey)) throw new Error('Invalid YOUTUBE_API_KEY');
    }

    private async read(endpoint: string, params: Record<string, string>): Promise<Json> {
        const url = new URL('https://youtube.googleapis.com/youtube/v3/' + endpoint);
        url.search = new URLSearchParams(params).toString();
        let response: Response;
        try {
            response = await this.fetcher(url, { headers: { 'x-goog-api-key': this.apiKey }, redirect: 'error', signal: AbortSignal.timeout(10000) });
        } catch {
            throw new SyncError('UPSTREAM_UNAVAILABLE', 'เชื่อมต่อ YouTube ไม่ได้');
        }
        if (response.ok) return response.json() as Promise<Json>;
        const body = await response.json().catch(() => ({})) as Json;
        const reason = body.error?.errors?.[0]?.reason;
        if (response.status === 403 && /quota|rateLimit/i.test(String(reason))) throw new SyncError('UPSTREAM_RATE_LIMIT', 'โควตา YouTube API ของวันนี้หมดแล้ว');
        if (response.status === 400 || response.status === 403) throw new SyncError('UPSTREAM_AUTH', 'YouTube ปฏิเสธ API key กรุณาตรวจ YOUTUBE_API_KEY');
        throw new SyncError('UPSTREAM_UNAVAILABLE', 'YouTube ตอบกลับผิดปกติ');
    }

    async profile(handle: string): Promise<AccountProfile> {
        const body = await this.read('channels', { part: 'snippet,statistics,contentDetails', forHandle: '@' + handle,
            fields: 'items(id,snippet(title,customUrl,thumbnails),statistics(subscriberCount,hiddenSubscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)))' });
        const items = Array.isArray(body.items) ? body.items : [];
        if (items.length !== 1) throw new SyncError('ACCOUNT_NOT_FOUND', 'ไม่พบช่อง YouTube นี้');
        const channel = items[0];
        const uploads = channel.contentDetails?.relatedPlaylists?.uploads;
        if (!CHANNEL_ID.test(channel.id ?? '') || !UPLOADS_ID.test(uploads ?? '')) throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งข้อมูลช่องไม่ครบ');
        this.channels.set(handle, { id: channel.id, uploads });
        const stats = channel.statistics ?? {};
        return {
            handle,
            platformId: channel.id,
            displayName: typeof channel.snippet?.title === 'string' ? channel.snippet.title : null,
            avatarUrl: thumbnail(channel.snippet?.thumbnails),
            isVerified: false, // Not exposed by the Data API.
            followers: stats.hiddenSubscriberCount ? null : counter(stats.subscriberCount),
            likes: null,
            views: counter(stats.viewCount),
            postsCount: counter(stats.videoCount),
        };
    }

    async posts(handle: string, cursor: string): Promise<PostPage> {
        if (!this.channels.has(handle)) await this.profile(handle);
        const channel = this.channels.get(handle)!;
        const page = await this.read('playlistItems', { part: 'contentDetails', playlistId: channel.uploads, maxResults: '50',
            fields: 'nextPageToken,items(contentDetails(videoId))', ...(cursor === '0' ? {} : { pageToken: cursor }) });
        if (!Array.isArray(page.items)) throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งรายการคลิปไม่ถูกต้อง');
        const ids = page.items.map((item: Json) => item.contentDetails?.videoId);
        if (ids.some((id: unknown) => typeof id !== 'string' || !VIDEO_ID.test(id))) throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งรหัสคลิปไม่ถูกต้อง');
        const nextCursor = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : null;
        if (!ids.length) return { posts: [], nextCursor };
        const details = await this.read('videos', { part: 'snippet,statistics,status,contentDetails', id: ids.join(','),
            fields: 'items(id,snippet(channelId,title,publishedAt,thumbnails),status(privacyStatus),statistics(viewCount,likeCount,commentCount),contentDetails(duration))' });
        if (!Array.isArray(details.items)) throw new SyncError('INVALID_UPSTREAM_DATA', 'YouTube ส่งสถิติคลิปไม่ถูกต้อง');
        // Private, unlisted and deleted uploads are skipped; only public clips of this channel are stored.
        const posts = details.items
            .filter((item: Json) => ids.includes(item.id) && item.snippet?.channelId === channel.id && item.status?.privacyStatus === 'public')
            .map(parseVideo);
        return { posts, nextCursor };
    }
}
