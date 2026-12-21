import type { MetricValue } from '../multiplatform/contracts';

export const STAGING_VIEWS_COMPARISON_DAYS = 7;
export type Platform = 'tiktok' | 'youtube';
export type CollectedMetric = MetricValue | { value: string; status: 'precision_unknown' };

export interface AccountMetadata {
    platform: Platform;
    externalAccountId: string | null;
    handle: string;
    displayName: string | null;
    canonicalUrl: string;
    audienceKind: 'followers' | 'subscribers';
    audience: MetricValue;
    likes?: MetricValue;
    publications?: MetricValue;
}

export interface VideoReference {
    platform: Platform;
    externalVideoId: string;
}

export interface VideoDetails extends VideoReference {
    externalAccountId: string | null;
    accountHandle: string | null;
    canonicalUrl: string;
    title: string | null;
    description: string | null;
    thumbnailUrl: string | null;
    publishedAt: string | null;
    publishedDate: string | null;
    durationMs: number | null;
    fetchedAt: string;
    metrics: Record<'views' | 'likes' | 'comments' | 'shares' | 'saves', CollectedMetric>;
}

export interface VideoDiscovery {
    account: AccountMetadata;
    videos: VideoReference[];
}

export interface Collector {
    getAccount(handle: string): Promise<AccountMetadata>;
    discoverVideos(handle: string, limit: number): Promise<VideoDiscovery>;
    getVideoDetails(handle: string, videoId: string): Promise<VideoDetails>;
}

export type CollectorErrorCode = 'INVALID_HANDLE' | 'INVALID_VIDEO_ID' | 'INVALID_LIMIT'
    | 'PROCESS_BUSY' | 'PROCESS_START' | 'PROCESS_TIMEOUT' | 'OUTPUT_LIMIT'
    | 'INVALID_JSON' | 'UNEXPECTED_METADATA' | 'ACCESS_DENIED' | 'RATE_LIMIT'
    | 'UNAVAILABLE' | 'ARCHIVE_TAB_MISSING' | 'NETWORK_ERROR' | 'EXTRACTOR_FAILED';

export class CollectorError extends Error {
    constructor(readonly code: CollectorErrorCode) {
        super(code);
        this.name = 'CollectorError';
    }
}
