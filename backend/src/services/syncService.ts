import { SyncStore } from './syncStore';
import { normalizeHandle, SyncConfig } from './syncConfig';
import { type Collector, LeaseLostError, type PostPage, SyncError, type SyncMode, type SyncSource } from './syncTypes';

export type RuntimeStore = Pick<SyncStore, 'platform'|'acquire'|'requestStarted'|'saveProfile'|'savePost'|'pageSaved'|'cursorSaved'|'finish'|'status'|'lastPagesAt'>;
type Acquired = NonNullable<Awaited<ReturnType<RuntimeStore['acquire']>>>;

/** Runs one account's sync for one platform: profile, newest page, then a bounded scan of older pages. */
export class SyncService {
    constructor(private store: RuntimeStore, private collector: Collector, readonly config: SyncConfig,
        private wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
        private random: () => number = Math.random) {}

    get platform() { return this.store.platform; }

    async run(value: unknown, source: SyncSource, mode: SyncMode) {
        const handle = normalizeHandle(value, this.platform);
        const acquired = await this.store.acquire(handle, source, mode);
        if (!acquired) return { skipped: true as const, run: null, profile: null };
        return this.execute(handle, source, mode, acquired);
    }

    async start(value: unknown, source: SyncSource, mode: SyncMode) {
        const handle = normalizeHandle(value, this.platform);
        const acquired = await this.store.acquire(handle, source, mode);
        if (!acquired) return { accepted: false, skipped: true, runId: null };
        // The lease and running record are durable before responding. A crash is reconciled as interrupted.
        void this.execute(handle, source, mode, acquired).catch(() => {
            console.error(`[Sync] ${this.platform}/${handle}: worker interrupted; check run ${acquired.id}`);
        });
        return { accepted: true, skipped: false, runId: acquired.id };
    }

    private async execute(handle: string, source: SyncSource, mode: SyncMode, acquired: Acquired) {
        const { id, accountId, state } = acquired;
        let profile = null;
        let error: { code: string; message: string } | undefined;
        const seen = new Set<string>();
        const cursors = new Set<string>(['0']);
        let latestNext: string | null = null;
        let requested = false;
        let fallback: string | undefined;
        try {
            const request = async <T>(work: () => Promise<T>) => {
                if (requested) await this.wait(this.config.delayMs + Math.floor(this.random() * (this.config.delayJitterMs + 1)));
                await this.store.requestStarted(accountId, id);
                requested = true;
                return work();
            };
            profile = await request(() => this.collector.profile(handle));
            await this.store.saveProfile(accountId, id, profile);
            fallback = profile.fallback;
            // Some sources (public TikTok) limit how often clips may be listed; a manual refresh then updates the profile only.
            if (source === 'manual' && this.config.manualPostsEveryHours > 0) {
                const last = await this.store.lastPagesAt(accountId);
                if (last && Date.now() - last.getTime() < this.config.manualPostsEveryHours * 3600000) {
                    const run = await this.store.finish(accountId, id);
                    return { skipped: false as const, run, profile };
                }
            }
            const savePage = async (page: PostPage) => {
                for (const post of page.posts) {
                    if (seen.has(post.postId)) continue;
                    await this.store.savePost(accountId, id, post);
                    seen.add(post.postId);
                }
                await this.store.pageSaved(accountId, id);
            };
            const latest = await request(() => this.collector.posts(handle, '0'));
            latestNext = latest.nextCursor;
            // A nonempty public account returning no posts is not a successful refresh.
            if (!latest.posts.length && (profile.postsCount ?? 0) > 0) throw new SyncError('EMPTY_VIDEO_RESPONSE', 'ช่องมีคลิปแต่บริการไม่ส่งรายการคลิปกลับมา');
            const due = mode === 'backfill' || new Date(state.cursor_due_at).getTime() <= Date.now();
            await savePage(latest);
            fallback ??= latest.fallback;
            // A backup source cannot continue the main source's older-clip scan; leave its cursor for the next run.
            if (latest.fallback) {
                // Skip the older-clip scan this run.
            } else if (!latest.nextCursor) {
                await this.store.cursorSaved(accountId, id, null, true, this.config.olderRefreshHours);
            } else {
                let cursor = state.cursor ?? (due ? latest.nextCursor : null);
                if (cursor && !state.cursor) await this.store.cursorSaved(accountId, id, cursor, false, this.config.olderRefreshHours);
                const budget = mode === 'latest' ? 0 : mode === 'backfill' ? this.config.backfillPages : this.config.olderPages;
                for (let pageNumber = 0; cursor && pageNumber < budget; pageNumber++) {
                    if (cursors.has(cursor)) throw new SyncError('INVALID_PAGINATION', 'บริการส่ง cursor ซ้ำ งานจะเริ่มรอบคลิปเก่าใหม่ในครั้งถัดไป');
                    cursors.add(cursor);
                    const page = await request(() => this.collector.posts(handle, cursor!));
                    if (page.nextCursor && cursors.has(page.nextCursor)) throw new SyncError('INVALID_PAGINATION', 'บริการส่ง cursor ซ้ำ งานจะเริ่มรอบคลิปเก่าใหม่ในครั้งถัดไป');
                    await savePage(page);
                    cursor = page.nextCursor;
                    // Persist a continuation only after the entire page is saved.
                    await this.store.cursorSaved(accountId, id, cursor, cursor === null, this.config.olderRefreshHours);
                }
            }
        } catch (cause) {
            if (cause instanceof LeaseLostError) throw cause;
            error = cause instanceof SyncError ? { code: cause.code, message: cause.message }
                : { code: 'STORAGE_ERROR', message: 'บันทึกข้อมูลไม่สำเร็จ กรุณาตรวจสถานะแล้วลองใหม่' };
            if (cause instanceof SyncError && cause.code === 'INVALID_PAGINATION' && latestNext) {
                await this.store.cursorSaved(accountId, id, latestNext, false, this.config.olderRefreshHours);
            }
        }
        if (!error && fallback) error = { code: 'FALLBACK_SOURCE', message: fallback };
        const run = await this.store.finish(accountId, id, error);
        return { skipped: false as const, run, profile };
    }

    async status(value: unknown) {
        const handle = normalizeHandle(value, this.platform);
        const status = await this.store.status(handle);
        return {
            username: handle, running: status.running,
            lastSuccessfulAt: status.state?.last_success_at ?? null,
            lastFullScanAt: status.state?.last_full_scan_at ?? null,
            olderScanPending: Boolean(status.state?.cursor),
            latestRun: status.history[0] ?? null,
            history: status.history,
            scheduler: { mode: this.config.schedulerMode, schedule: this.config.schedule, timeZone: 'Asia/Bangkok' },
        };
    }
}
