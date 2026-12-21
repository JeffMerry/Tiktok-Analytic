import { SyncError, type AccountProfile, type Collector, type PostPage } from '../services/syncTypes';

/** RapidAPI errors after which the public collector is tried instead. A missing or renamed account is not one of them. */
const FALLBACK_CODES = new Set(['UPSTREAM_RATE_LIMIT', 'UPSTREAM_UNAVAILABLE', 'UPSTREAM_REJECTED', 'INVALID_UPSTREAM_DATA']);

const note = (error: SyncError) =>
    `RapidAPI ใช้ไม่ได้ (${error.code}) จึงใช้ข้อมูลสาธารณะของ TikTok แทน วิว ไลก์ และผู้ติดตามวันนี้เป็นตัวเลขปัดเศษ`;

/**
 * RapidAPI first, public TikTok (embed + yt-dlp) only when RapidAPI fails, so exact counters are kept whenever possible.
 * A fallback page carries `fallback`, which makes the engine skip the older-clip scan and record the run as partial;
 * the RapidAPI scan cursor is left untouched for the next normal run.
 */
export class TikTokFallbackCollector implements Collector {
    constructor(private primary: Collector, private backup: Collector) {}

    private async withBackup<T extends object>(work: () => Promise<T>, backup: () => Promise<T>): Promise<T & { fallback?: string }> {
        try { return await work(); }
        catch (error) {
            if (!(error instanceof SyncError) || !FALLBACK_CODES.has(error.code)) throw error;
            try { return { ...(await backup()), fallback: note(error) }; }
            // If the backup cannot help either, report the RapidAPI failure, which is the one to fix.
            catch { throw error; }
        }
    }

    profile(handle: string): Promise<AccountProfile> {
        return this.withBackup(() => this.primary.profile(handle), () => this.backup.profile(handle));
    }

    posts(handle: string, cursor: string): Promise<PostPage> {
        // Older pages use RapidAPI cursors, which the public collector cannot continue.
        if (cursor !== '0') return this.primary.posts(handle, cursor);
        return this.withBackup(() => this.primary.posts(handle, '0'), async () => ({ ...(await this.backup.posts(handle, '0')), nextCursor: null }));
    }
}
