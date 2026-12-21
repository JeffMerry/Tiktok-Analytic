import axios, { AxiosInstance } from 'axios';
import dotenv from 'dotenv';
import { normalizeUsername } from '../services/syncConfig';
import { SyncError, type AccountProfile, type Collector, type PostPage, type PostSnapshot } from '../services/syncTypes';

dotenv.config({ quiet: true });

function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyncError('INVALID_UPSTREAM_DATA', 'รูปแบบข้อมูลจาก TikTok ไม่ถูกต้อง');
    return value as Record<string, unknown>;
}
const first = (...values: unknown[]) => values.find(value => value !== undefined && value !== null);
function count(value: unknown): number {
    const parsed = typeof value === 'number' || typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new SyncError('INVALID_UPSTREAM_DATA', 'สถิติจาก TikTok ไม่ครบหรือไม่ถูกต้อง');
    return parsed;
}

export function parseVideo(value: unknown): PostSnapshot {
    const video = object(value);
    const videoId = String(first(video.video_id, video.id, ''));
    const postedSeconds = count(video.create_time);
    const postedAt = new Date(postedSeconds * 1000);
    if (!videoId || !Number.isFinite(postedAt.getTime()) || postedSeconds === 0) throw new SyncError('INVALID_UPSTREAM_DATA', 'ข้อมูลรหัสคลิปหรือเวลาโพสต์ไม่ครบ');
    return {
        postId: videoId, publishedAt: postedAt, format: 'video',
        caption: String(first(video.title, video.desc, '')),
        thumbnailUrl: String(first(video.cover, video.origin_cover, video.dynamic_cover, video.cover_url, '')),
        duration: count(video.duration ?? 0),
        views: count(first(video.play_count, video.views)),
        likes: count(first(video.digg_count, video.likes)),
        comments: count(first(video.comment_count, video.comments)),
        shares: count(first(video.share_count, video.shares)),
        saves: count(first(video.collect_count, video.favorites, 0)),
    };
}

/** TikTok through TikWM on RapidAPI. */
export class TikwmProvider implements Collector {
    constructor(private client: Pick<AxiosInstance, 'get'> = axios.create({
        baseURL: `https://${process.env.RAPIDAPI_HOST}`,
        timeout: 15000,
        headers: { 'X-RapidAPI-Key': process.env.RAPIDAPI_KEY, 'X-RapidAPI-Host': process.env.RAPIDAPI_HOST },
    })) {}

    private async request(path: string, params: Record<string, string | number>) {
        try {
            const response = await this.client.get(path, { params });
            const envelope = object(response.data);
            if (envelope.code !== undefined && Number(envelope.code) !== 0) throw new SyncError('UPSTREAM_REJECTED', 'บริการ TikTok ปฏิเสธคำขอ กรุณาลองใหม่ภายหลัง');
            return object(envelope.data ?? envelope);
        } catch (error) {
            if (error instanceof SyncError) throw error;
            if (axios.isAxiosError(error) && error.response?.status === 429) throw new SyncError('UPSTREAM_RATE_LIMIT', 'ถึงขีดจำกัดคำขอ TikTok กรุณาลองใหม่ภายหลัง');
            throw new SyncError('UPSTREAM_UNAVAILABLE', 'เชื่อมต่อบริการ TikTok ไม่สำเร็จ กรุณาลองใหม่ภายหลัง');
        }
    }

    async profile(username: string): Promise<AccountProfile> {
        const raw = await this.request('/user/info', { unique_id: username });
        const user = object(raw.user), stats = object(raw.stats);
        const canonical = normalizeUsername(first(user.uniqueId, user.unique_id, username));
        if (canonical !== username) throw new SyncError('USERNAME_CHANGED', 'ชื่อช่องเปลี่ยนไป โปรดใช้ชื่อช่องปัจจุบัน');
        return {
            handle: canonical, displayName: String(user.nickname ?? username),
            avatarUrl: String(first(user.avatarMedium, user.avatar, '')), isVerified: user.verified === true,
            followers: count(first(stats.followerCount, stats.followers)),
            likes: count(first(stats.heartCount, stats.heart, stats.likes)),
            postsCount: count(first(stats.videoCount, stats.video_count)),
        };
    }

    async posts(username: string, cursor: string): Promise<PostPage> {
        const raw = await this.request('/user/posts', { unique_id: username, count: 30, cursor, sort_type: 0 });
        // TikWM can append pinned clips to the 30 requested regular posts.
        if (!Array.isArray(raw.videos) || raw.videos.length > 60) throw new SyncError('INVALID_UPSTREAM_DATA', 'รายการคลิปจาก TikTok ไม่ครบถ้วนหรือเกินขนาดที่ร้องขอ');
        const regularPosts = raw.videos.filter(value => ![true, 1, '1'].includes(object(value).is_top as boolean | number | string));
        if (regularPosts.length > 30) throw new SyncError('INVALID_UPSTREAM_DATA', 'จำนวนคลิปปกติเกินขนาดหน้าที่ร้องขอ');
        const more = first(raw.hasMore, raw.has_more);
        if (![true, false, 0, 1, '0', '1'].includes(more as boolean | number | string)) throw new SyncError('INVALID_PAGINATION', 'ข้อมูลแบ่งหน้าจาก TikTok ไม่ครบถ้วน');
        const hasMore = more === true || more === 1 || more === '1';
        const next = first(raw.cursor, raw.next_cursor);
        const nextCursor = next === undefined ? '' : String(next);
        if (hasMore && (!raw.videos.length || !nextCursor || nextCursor === '0' || nextCursor === cursor)) {
            throw new SyncError('INVALID_PAGINATION', 'ไม่สามารถเลื่อนไปหน้าถัดไปของคลิปได้');
        }
        return { posts: raw.videos.map(parseVideo), nextCursor: hasMore ? nextCursor : null };
    }
}
