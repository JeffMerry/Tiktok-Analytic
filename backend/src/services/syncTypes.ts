export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'facebook';
export const PLATFORMS: readonly Platform[] = ['tiktok', 'youtube', 'instagram', 'facebook'];

/** Account-level counters as one platform reports them. NULL means not returned, never zero. */
export interface AccountProfile {
    /** Set when a backup source produced this profile; the run is then recorded as partial. */
    fallback?: string;
    handle: string;
    platformId?: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    isVerified: boolean;
    followers: number | null;
    likes: number | null;
    views?: number | null;
    postsCount: number | null;
    extra?: Record<string, unknown>;
}

export interface PostSnapshot {
    postId: string;
    format?: string;
    caption: string | null;
    url?: string | null;
    thumbnailUrl: string | null;
    duration: number | null;
    publishedAt: Date | null;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    extra?: Record<string, unknown>;
}

/** `fallback` explains that a backup source produced this page (see collectors/tiktokFallback.ts). */
export interface PostPage { posts: PostSnapshot[]; nextCursor: string | null; fallback?: string }

/** One implementation per platform: collectors/tiktok.ts, later youtube.ts, instagram.ts, facebook.ts. */
export interface Collector {
    profile(handle: string): Promise<AccountProfile>;
    /** cursor '0' is the newest page. */
    posts(handle: string, cursor: string): Promise<PostPage>;
}

export type SyncSource = 'manual' | 'cron' | 'scheduler' | 'backfill';
export type SyncMode = 'latest' | 'rotating' | 'backfill';
export interface SyncRun {
    id: string;
    username: string;
    source: SyncSource;
    mode: SyncMode;
    status: 'running' | 'succeeded' | 'partial' | 'failed';
    report_date: string;
    started_at: Date | string;
    finished_at: Date | string | null;
    profile_saved: boolean | null;
    videos_processed: number | null;
    pages_processed: number | null;
    api_requests: number;
    sweep_completed: boolean | null;
    error_code: string | null;
    error_message: string | null;
}

export class SyncError extends Error {
    constructor(public code: string, message: string) { super(message); }
}
export class SyncBusyError extends SyncError {
    constructor() { super('SYNC_BUSY', 'ช่องนี้กำลังอัปเดตข้อมูล กรุณารอสักครู่'); }
}
export class LeaseLostError extends SyncError {
    constructor() { super('LEASE_LOST', 'งานอัปเดตหมดอายุหรือถูกแทนที่แล้ว'); }
}
