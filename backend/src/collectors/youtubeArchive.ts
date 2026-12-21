import { metadata, playlistVideoId } from './collector';
import { CollectorError } from './types';
import type { Extract } from './ytDlp';

const tabs = ['videos', 'shorts', 'streams'] as const;
const videoId = /^[\w-]{11}$/;
const channelId = /^UC[\w-]{22}$/;
const handlePattern = /^[\p{L}\p{M}\p{N}_.·-]{1,30}$/u;

export interface YouTubeArchive {
    handle: string;
    channelId: string;
    videoIds: string[];
    tabs: Record<typeof tabs[number], number>;
}

export async function discoverYouTubeArchive(extract: Extract, handle: string, expectedChannelId: string): Promise<YouTubeArchive> {
    if (!handlePattern.test(handle)) throw new CollectorError('INVALID_HANDLE');
    if (!channelId.test(expectedChannelId)) throw new CollectorError('UNEXPECTED_METADATA');
    const videoIds = new Set<string>();
    const counts = { videos: 0, shorts: 0, streams: 0 };
    let verified = false;
    for (const tab of tabs) {
        let result: Record<string, unknown>;
        try {
            result = metadata(await extract(`https://www.youtube.com/@${encodeURIComponent(handle)}/${tab}`, { archive: true }));
        } catch (error) {
            if (error instanceof CollectorError && error.code === 'ARCHIVE_TAB_MISSING') continue;
            throw error;
        }
        if ((result.channel_id ?? result.id) !== expectedChannelId || !Array.isArray(result.entries)) {
            throw new CollectorError('UNEXPECTED_METADATA');
        }
        verified = true;
        const ids = new Set<string>();
        for (const entry of result.entries) {
            // Null or private/unlisted records are outside the public catalog.
            if (entry === null) continue;
            const row = metadata(entry);
            if (['private', 'unlisted', 'needs_auth', 'subscriber_only', 'premium_only'].includes(String(row.availability))) continue;
            if (row.channel_id && row.channel_id !== expectedChannelId) throw new CollectorError('UNEXPECTED_METADATA');
            ids.add(playlistVideoId(row, videoId));
        }
        counts[tab] = ids.size;
        for (const id of ids) videoIds.add(id);
    }
    if (!verified) throw new CollectorError('UNEXPECTED_METADATA');
    return { handle, channelId: expectedChannelId, videoIds: [...videoIds], tabs: counts };
}
