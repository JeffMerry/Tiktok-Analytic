import { counter, string, YtDlpCollector, type Metadata } from './collector';
import type { AccountMetadata } from './types';

function secondaryId(input: unknown) {
    const id = string(input);
    return id && /^MS4wLjABAAAA[\w-]+$/.test(id) ? id : null;
}

export class TikTokCollector extends YtDlpCollector {
    protected readonly platform = 'tiktok' as const;
    protected readonly handlePattern = /^[a-z0-9_.]{1,100}$/i;
    protected readonly videoIdPattern = /^\d{1,24}$/;

    protected accountUrl(handle: string) { return `https://www.tiktok.com/@${handle}`; }
    protected videoUrl(handle: string, videoId: string) { return `${this.accountUrl(handle)}/video/${videoId}`; }

    protected accountMetadata(raw: Metadata, handle: string): AccountMetadata {
        return {
            platform: this.platform, externalAccountId: secondaryId(raw.id), handle,
            displayName: string(raw.channel), canonicalUrl: this.accountUrl(handle),
            audienceKind: 'followers', audience: counter(raw.channel_follower_count),
        };
    }

    protected videoOwner(raw: Metadata) {
        return { externalAccountId: secondaryId(raw.channel_id), accountHandle: string(raw.uploader) };
    }

    protected interactions(raw: Metadata) {
        // yt-dlp's TikTok extractor maps the platform share count to repost_count.
        return { shares: counter(raw.repost_count), saves: counter(raw.save_count) };
    }
}
