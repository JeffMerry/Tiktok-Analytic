import type { MetricValue } from '../multiplatform/contracts';
import { CollectorError, type AccountMetadata, type CollectedMetric, type Collector, type Platform, type VideoDetails } from './types';
import type { Extract } from './ytDlp';

export type Metadata = Record<string, unknown>;

export function metadata(input: unknown): Metadata {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollectorError('UNEXPECTED_METADATA');
    return input as Metadata;
}

export function string(input: unknown): string | null {
    return typeof input === 'string' && input.trim() ? input : null;
}

export function playlistVideoId(entry: Metadata, pattern: RegExp): string {
    const id = string(entry.id);
    if (!id || !pattern.test(id)) throw new CollectorError('UNEXPECTED_METADATA');
    return id;
}

export function counter(input: unknown, status?: 'exact' | 'rounded'): MetricValue;
export function counter(input: unknown, status: 'precision_unknown'): CollectedMetric;
export function counter(input: unknown, status: 'exact' | 'rounded' | 'precision_unknown' = 'exact'): CollectedMetric {
    if (typeof input === 'number' && Number.isSafeInteger(input) && input >= 0) return { value: String(input), status };
    if (typeof input === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(input) && BigInt(input) <= 9223372036854775807n) {
        return { value: input, status };
    }
    return { value: null, status: 'not_returned' };
}

function publishedAt(timestamp: unknown) {
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
    const date = new Date(timestamp * 1000);
    return Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}

function publishedDate(uploadDate: unknown) {
    if (typeof uploadDate !== 'string' || !/^\d{8}$/.test(uploadDate)) return null;
    const date = `${uploadDate.slice(0, 4)}-${uploadDate.slice(4, 6)}-${uploadDate.slice(6)}`;
    const parsed = new Date(date);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function durationMs(duration: unknown) {
    if (typeof duration !== 'number' || duration < 0) return null;
    const ms = Math.round(duration * 1000);
    return Number.isSafeInteger(ms) ? ms : null;
}

export abstract class YtDlpCollector implements Collector {
    protected abstract readonly platform: Platform;
    protected abstract readonly handlePattern: RegExp;
    protected abstract readonly videoIdPattern: RegExp;
    protected abstract accountUrl(handle: string): string;
    protected abstract videoUrl(handle: string, videoId: string): string;
    protected abstract accountMetadata(raw: Metadata, handle: string): AccountMetadata;
    protected abstract videoOwner(raw: Metadata): Pick<VideoDetails, 'externalAccountId' | 'accountHandle'>;
    protected abstract interactions(raw: Metadata): Pick<VideoDetails['metrics'], 'shares' | 'saves'>;

    constructor(protected readonly extract: Extract) {}

    protected likesAndComments(raw: Metadata): Pick<VideoDetails['metrics'], 'likes' | 'comments'> {
        return { likes: counter(raw.like_count), comments: counter(raw.comment_count) };
    }

    protected normalizeHandle(value: string) {
        if (typeof value !== 'string') throw new CollectorError('INVALID_HANDLE');
        const handle = value.trim().replace(/^@/, '');
        if (!this.handlePattern.test(handle)) throw new CollectorError('INVALID_HANDLE');
        return handle;
    }

    async getAccount(handle: string) {
        return (await this.discoverVideos(handle, 1)).account;
    }

    protected discoveryHandle(input: string, limit: number) {
        const handle = this.normalizeHandle(input);
        if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new CollectorError('INVALID_LIMIT');
        return handle;
    }

    protected async readVideoList(url: string, limit: number) {
        const raw = metadata(await this.extract(url, { listLimit: limit }));
        if (!Array.isArray(raw.entries) || raw.entries.length > limit) throw new CollectorError('UNEXPECTED_METADATA');
        const ids = raw.entries.filter(entry => entry !== null)
            .map(entry => playlistVideoId(metadata(entry), this.videoIdPattern));
        return { raw, ids };
    }

    async discoverVideos(input: string, limit: number) {
        const handle = this.discoveryHandle(input, limit);
        const { raw, ids } = await this.readVideoList(this.accountUrl(handle), limit);
        return {
            account: this.accountMetadata(raw, handle),
            videos: Array.from(new Set(ids), externalVideoId => ({ platform: this.platform, externalVideoId })),
        };
    }

    async getVideoDetails(input: string, externalVideoId: string): Promise<VideoDetails> {
        const handle = this.normalizeHandle(input);
        if (typeof externalVideoId !== 'string' || !this.videoIdPattern.test(externalVideoId)) {
            throw new CollectorError('INVALID_VIDEO_ID');
        }
        const canonicalUrl = this.videoUrl(handle, externalVideoId);
        const raw = metadata(await this.extract(canonicalUrl, { video: true }));
        if (raw.id !== externalVideoId || raw.entries !== undefined) throw new CollectorError('UNEXPECTED_METADATA');
        const owner = this.videoOwner(raw);
        if (owner.accountHandle && owner.accountHandle.toLowerCase() !== handle.toLowerCase()) {
            throw new CollectorError('UNEXPECTED_METADATA');
        }
        return {
            platform: this.platform, externalVideoId, canonicalUrl, ...owner,
            title: string(raw.title), description: string(raw.description), thumbnailUrl: string(raw.thumbnail),
            publishedAt: publishedAt(raw.timestamp), publishedDate: publishedDate(raw.upload_date),
            durationMs: durationMs(raw.duration), fetchedAt: new Date().toISOString(),
            metrics: {
                views: counter(raw.view_count), ...this.likesAndComments(raw), ...this.interactions(raw),
            },
        };
    }
}
