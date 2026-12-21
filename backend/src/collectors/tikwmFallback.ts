import type { AxiosInstance, AxiosRequestConfig } from 'axios';
import { TikwmProvider } from '../services/tiktokApi';
import { SyncError } from '../services/syncTypes';
import { counter } from './collector';
import { CollectorError, type Collector } from './types';

export function createTikwmFallback(client: Pick<AxiosInstance, 'get'>): Collector {
    const provider = new TikwmProvider(client);
    const accountUrl = (handle: string) => `https://www.tiktok.com/@${handle}`;
    const videoUrl = (handle: string, id: string) => `${accountUrl(handle)}/video/${id}`;
    async function call<T>(work: () => Promise<T>) {
        try { return await work(); }
        catch (error) {
            if (error instanceof CollectorError) throw error;
            if (error instanceof SyncError && error.code === 'UPSTREAM_RATE_LIMIT') throw new CollectorError('RATE_LIMIT');
            if (error instanceof SyncError && error.code === 'UPSTREAM_REJECTED') throw new CollectorError('ACCESS_DENIED');
            throw new CollectorError('EXTRACTOR_FAILED');
        }
    }
    const getAccount = (handle: string) => call(async () => {
        let identity: unknown;
        const profileClient: Pick<AxiosInstance, 'get'> = {
            async get<T, R, D, P>(url: string, config?: AxiosRequestConfig<D, P>) {
                const response = await client.get<T, R, D, P>(url, config);
                const envelope = (response as { data?: { data?: { user?: Record<string, unknown> }; user?: Record<string, unknown> } }).data;
                const user = envelope?.data?.user ?? envelope?.user;
                identity = user?.secUid ?? user?.sec_uid;
                return response;
            },
        };
        const profile = await new TikwmProvider(profileClient).profile(handle);
        return {
            platform: 'tiktok' as const,
            externalAccountId: typeof identity === 'string' && /^MS4wLjABAAAA[\w-]+$/.test(identity) ? identity : null,
            handle: profile.username,
            displayName: profile.displayName, canonicalUrl: accountUrl(profile.username),
            audienceKind: 'followers' as const, audience: counter(profile.followers),
            likes: counter(profile.likes), publications: counter(profile.videoCount),
        };
    });
    return {
        getAccount,
        // Reuse the account binding for discovery. Its stats are read separately by the daily job.
        discoverVideos: (handle, limit) => call(async () => {
            const page = await provider.posts(handle, '0');
            return {
                account: { platform: 'tiktok', externalAccountId: null, handle, displayName: null,
                    canonicalUrl: accountUrl(handle), audienceKind: 'followers', audience: counter(null) },
                videos: Array.from(new Set(page.videos.map(video => video.videoId))).slice(0, limit)
                    .map(externalVideoId => ({ platform: 'tiktok', externalVideoId })),
            };
        }),
        getVideoDetails: (handle, externalVideoId) => call(async () => {
            // The legacy parser defaults missing saves and duration to zero. Read presence from
            // the same Axios response so this path can preserve a real zero and keep missing data null.
            let raw: Record<string, unknown> | undefined;
            const request: Pick<AxiosInstance, 'get'> = {
                async get<T, R, D, P>(url: string, config?: AxiosRequestConfig<D, P>) {
                    const response = await client.get<T, R, D, P>(url, config);
                    const envelope = (response as { data?: { data?: { videos?: unknown }; videos?: unknown } }).data;
                    const items = envelope?.data?.videos ?? envelope?.videos;
                    if (Array.isArray(items)) raw = items.find(item => String(item?.video_id ?? item?.id) === externalVideoId);
                    return response;
                },
            };
            const page = await new TikwmProvider(request).posts(handle, '0');
            const video = page.videos.find(item => item.videoId === externalVideoId);
            if (!video) throw new CollectorError('UNAVAILABLE');
            return {
                platform: 'tiktok', externalVideoId, externalAccountId: null, accountHandle: handle,
                canonicalUrl: videoUrl(handle, externalVideoId), title: null, description: video.caption || null,
                thumbnailUrl: video.coverUrl || null, publishedAt: video.postedAt.toISOString(), publishedDate: null,
                durationMs: raw?.duration == null ? null : video.duration * 1000, fetchedAt: new Date().toISOString(),
                metrics: {
                    views: counter(video.views), likes: counter(video.likes), comments: counter(video.comments),
                    shares: counter(video.shares), saves: counter(raw?.collect_count ?? raw?.favorites),
                },
            };
        }),
    };
}
