import { counter, metadata, string, YtDlpCollector, type Metadata } from './collector';
import type { MetricValue } from '../multiplatform/contracts';
import { CollectorError, type AccountMetadata, type VideoDiscovery } from './types';
import type { Extract } from './ytDlp';

function channelId(input: unknown) {
    const id = string(input);
    return id && /^UC[\w-]{22}$/.test(id) ? id : null;
}

function reportedHandle(input: unknown) {
    const handle = string(input);
    return handle?.startsWith('@') ? handle.slice(1) : null;
}

export class YouTubeCollector extends YtDlpCollector {
    constructor(extract: Extract, private readonly discoverShorts = false) { super(extract); }

    protected readonly platform = 'youtube' as const;
    protected readonly handlePattern = /^[\p{L}\p{M}\p{N}_.·-]{1,30}$/u;
    protected readonly videoIdPattern = /^[\w-]{11}$/;

    protected accountUrl(handle: string) { return `https://www.youtube.com/@${encodeURIComponent(handle)}/videos`; }
    protected videoUrl(_handle: string, videoId: string) { return `https://www.youtube.com/watch?v=${videoId}`; }

    async discoverVideos(handle: string, limit: number): Promise<VideoDiscovery> {
        if (!this.discoverShorts) return super.discoverVideos(handle, limit);
        return this.discoverPublicTabs(handle, limit);
    }

    private async discoverPublicTabs(input: string, limit: number): Promise<VideoDiscovery> {
        const handle = this.discoveryHandle(input, limit);
        const tabs: VideoDiscovery[] = [];
        for (const tab of ['videos', 'shorts']) {
            try {
                const { raw, ids } = await this.readVideoList(`https://www.youtube.com/@${encodeURIComponent(handle)}/${tab}`, limit);
                const account = this.accountMetadata(raw, handle);
                if (!account.externalAccountId || (tabs.length && account.externalAccountId !== tabs[0].account.externalAccountId)) {
                    throw new CollectorError('UNEXPECTED_METADATA');
                }
                const videos = ids.map(externalVideoId => ({ platform: this.platform, externalVideoId }));
                tabs.push({ account, videos });
            } catch (error) {
                if (!(error instanceof CollectorError && error.code === 'ARCHIVE_TAB_MISSING')) throw error;
            }
        }
        if (!tabs.length) throw new CollectorError('UNAVAILABLE');
        const seen = new Map<string, VideoDiscovery['videos'][number]>();
        for (let index = 0; index < limit && seen.size < limit; index++) {
            for (const tab of tabs) {
                const item = tab.videos[index];
                if (item && seen.size < limit) seen.set(item.externalVideoId, item);
            }
        }
        return { account: tabs[0].account, videos: [...seen.values()] };
    }

    async getAccount(handle: string) {
        const { account, videos } = await this.discoverVideos(handle, 1);
        const video = videos[0];
        if (!video || !account.externalAccountId || account.audience.value !== null) return account;
        try {
            const raw = metadata(await this.extract(this.videoUrl(handle, video.externalVideoId), { video: true }));
            const reported = reportedHandle(raw.uploader_id);
            const owner = channelId(raw.channel_id);
            if (raw.id !== video.externalVideoId || raw.entries !== undefined || owner && owner !== account.externalAccountId ||
                reported && reported.toLowerCase() !== account.handle.toLowerCase()) throw new CollectorError('UNEXPECTED_METADATA');
            return owner ? { ...account, audience: counter(raw.channel_follower_count, 'rounded') } : account;
        } catch (error) {
            if (error instanceof CollectorError && error.code === 'UNAVAILABLE') return account;
            throw error;
        }
    }

    protected accountMetadata(raw: Metadata, handle: string): AccountMetadata {
        const reported = reportedHandle(raw.uploader_id);
        if (reported && reported.toLowerCase() !== handle.toLowerCase()) throw new CollectorError('UNEXPECTED_METADATA');
        return {
            platform: this.platform, externalAccountId: channelId(raw.channel_id) ?? channelId(raw.id), handle,
            displayName: string(raw.channel), canonicalUrl: this.accountUrl(handle),
            audienceKind: 'subscribers', audience: counter(raw.channel_follower_count, 'rounded'),
        };
    }

    protected videoOwner(raw: Metadata) {
        return { externalAccountId: channelId(raw.channel_id), accountHandle: reportedHandle(raw.uploader_id) };
    }

    protected likesAndComments(raw: Metadata) {
        // yt-dlp can parse these counts from display text and exposes no precision indicator.
        return { likes: counter(raw.like_count, 'precision_unknown'), comments: counter(raw.comment_count, 'precision_unknown') };
    }

    protected interactions(): { shares: MetricValue; saves: MetricValue } {
        return { shares: { value: null, status: 'unsupported' }, saves: { value: null, status: 'unsupported' } };
    }
}
