import { SyncStore } from './syncStore';
import { normalizeUsername, SyncConfig } from './syncConfig';
import { LeaseLostError, SyncError, SyncMode, SyncSource, TikTokProvider, VideoPage } from './syncTypes';

export type PageCheckpoint = { cursor: string | null; complete: boolean; cooldownHours: number };
export type RuntimeStore = Pick<SyncStore, 'requestStarted'|'saveProfile'|'saveVideo'|'pageSaved'|'cursorSaved'|'finish'|'status'> & {
    acquire(username: string, source: SyncSource, mode: SyncMode): Promise<{id:string;state: import('./syncStore').SyncState}|null>;
    savePageAtomic?(username: string, id: string, channelId: number, page: VideoPage, checkpoint: PageCheckpoint | undefined, pageKey: string): Promise<void>;
};
export class SyncService {
    constructor(private store: RuntimeStore, private provider: TikTokProvider, readonly config: SyncConfig,
        private wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
        private settled?: (runId: string) => void) {}

    async run(value: unknown, source: SyncSource, mode: SyncMode) {
        const username = normalizeUsername(value);
        const acquired = await this.store.acquire(username, source, mode);
        if (!acquired) return { skipped: true as const, run: null, profile: null };
        return this.execute(username, mode, acquired);
    }

    async start(value: unknown, source: SyncSource, mode: SyncMode) {
        const username = normalizeUsername(value);
        const acquired = await this.store.acquire(username, source, mode);
        if (!acquired) return { accepted: false, skipped: true, runId: null };
        // The lease and running record are durable before responding. A crash is reconciled as interrupted.
        void this.execute(username, mode, acquired).catch(() => {
            console.error(`[Sync] ${username}: worker interrupted; check run ${acquired.id}`);
        });
        return { accepted: true, skipped: false, runId: acquired.id };
    }

    private async execute(username: string, mode: SyncMode, acquired: NonNullable<Awaited<ReturnType<RuntimeStore['acquire']>>>) {
        try {return await this.executeRun(username, mode, acquired);}
        finally {this.settled?.(acquired.id);}
    }

    private async executeRun(username: string, mode: SyncMode, acquired: NonNullable<Awaited<ReturnType<RuntimeStore['acquire']>>>) {
        const { id, state } = acquired;
        let profile = null;
        let error: { code: string; message: string } | undefined;
        const seen = new Set<string>();
        const cursors = new Set<string>(['0']);
        let latestNext: string | null = null;
        let requested = false;
        try {
            const request = async <T>(work: () => Promise<T>) => {
                if (requested) await this.wait(this.config.delayMs);
                await this.store.requestStarted(username, id);
                requested = true;
                return work();
            };
            profile = await request(() => this.provider.profile(username));
            const channelId = await this.store.saveProfile(username, id, profile);
            const savePage = async (page: VideoPage, checkpoint: PageCheckpoint | undefined, pageKey: string) => {
                if (this.store.savePageAtomic) {
                    const pageIds = new Set<string>();
                    const unique = page.videos.filter(video => {
                        if (seen.has(video.videoId) || pageIds.has(video.videoId)) return false;
                        pageIds.add(video.videoId); return true;
                    });
                    await this.store.savePageAtomic(username, id, channelId, { ...page, videos: unique }, checkpoint, pageKey);
                    unique.forEach(video => seen.add(video.videoId));
                    return;
                }
                for (const video of page.videos) {
                    if (seen.has(video.videoId)) continue;
                    await this.store.saveVideo(username, id, channelId, video);
                    seen.add(video.videoId);
                }
                await this.store.pageSaved(username, id);
            };
            const latest = await request(() => this.provider.posts(username, '0'));
            latestNext = latest.nextCursor;
            // A nonempty public channel returning no clips is not a successful refresh.
            if (!latest.videos.length && profile.videoCount > 0) throw new SyncError('EMPTY_VIDEO_RESPONSE', 'ช่องมีคลิปแต่บริการ TikTok ไม่ส่งรายการคลิปกลับมา');
            const due = mode === 'backfill' || new Date(state.older_due_at).getTime() <= Date.now();
            const firstCursor = state.older_cursor ?? (due ? latest.nextCursor : null);
            const checkpoint = !latest.nextCursor ? {cursor: null, complete: true, cooldownHours: this.config.olderRefreshHours}
                : firstCursor && !state.older_cursor ? {cursor: firstCursor, complete: false, cooldownHours: this.config.olderRefreshHours} : undefined;
            await savePage(latest, checkpoint, 'latest:0');
            if (!latest.nextCursor) {
                if (!this.store.savePageAtomic) await this.store.cursorSaved(username, id, null, true, this.config.olderRefreshHours);
            } else {
                let cursor = state.older_cursor ?? (due ? latest.nextCursor : null);
                if (!this.store.savePageAtomic && cursor && !state.older_cursor) await this.store.cursorSaved(username, id, cursor, false, this.config.olderRefreshHours);
                const budget = mode === 'latest' ? 0 : mode === 'backfill' ? this.config.backfillPages : this.config.olderPages;
                for (let pageNumber = 0; cursor && pageNumber < budget; pageNumber++) {
                    if (cursors.has(cursor)) throw new SyncError('INVALID_PAGINATION', 'บริการ TikTok ส่ง cursor ซ้ำ งานจะเริ่มรอบคลิปเก่าใหม่ในครั้งถัดไป');
                    cursors.add(cursor);
                    const page = await request(() => this.provider.posts(username, cursor!));
                    if (page.nextCursor && cursors.has(page.nextCursor)) throw new SyncError('INVALID_PAGINATION', 'บริการ TikTok ส่ง cursor ซ้ำ งานจะเริ่มรอบคลิปเก่าใหม่ในครั้งถัดไป');
                    await savePage(page, {cursor: page.nextCursor, complete: page.nextCursor === null, cooldownHours: this.config.olderRefreshHours}, 'older:' + cursor);
                    cursor = page.nextCursor;
                    // Persist a continuation only after the entire page is saved.
                    if (!this.store.savePageAtomic) await this.store.cursorSaved(username, id, cursor, cursor === null, this.config.olderRefreshHours);
                }
            }
        } catch (cause) {
            if (cause instanceof LeaseLostError) throw cause;
            error = cause instanceof SyncError ? { code: cause.code, message: cause.message }
                : { code: 'STORAGE_ERROR', message: 'บันทึกข้อมูลไม่สำเร็จ กรุณาตรวจสถานะแล้วลองใหม่' };
            if (cause instanceof SyncError && cause.code === 'INVALID_PAGINATION' && latestNext) {
                await this.store.cursorSaved(username, id, latestNext, false, this.config.olderRefreshHours);
            }
        }
        const run = await this.store.finish(username, id, error);
        return { skipped: false as const, run, profile };
    }

    async status(value: unknown) {
        const username = normalizeUsername(value);
        const status = await this.store.status(username);
        return {
            username, running: status.running,
            lastSuccessfulAt: status.state?.last_successful_at ?? null,
            lastFullScanAt: status.state?.last_sweep_completed_at ?? null,
            olderScanPending: Boolean(status.state?.older_cursor),
            latestRun: status.history[0] ?? null,
            history: status.history,
            scheduler: { mode: this.config.schedulerMode, schedule: this.config.schedule, timeZone: 'Asia/Bangkok' },
        };
    }
}
