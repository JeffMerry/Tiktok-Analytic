export interface TikTokUserInfo {
    username: string;
    displayName: string;
    avatarUrl: string;
    isVerified: boolean;
    followers: number;
    likes: number;
    videoCount: number;
}

export interface VideoSnapshot {
    videoId: string;
    caption: string;
    coverUrl: string;
    duration: number;
    postedAt: Date;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    favorites: number;
}

export interface VideoPage { videos: VideoSnapshot[]; nextCursor: string | null }
export interface TikTokProvider {
    profile(username: string): Promise<TikTokUserInfo>;
    posts(username: string, cursor: string): Promise<VideoPage>;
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
    quota_units?: number | null;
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
