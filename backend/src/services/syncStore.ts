import { randomUUID } from 'crypto';
import type { Database, DatabaseQuery } from '../config/db';
import { reportingDate } from './reporting';
import { LeaseLostError, SyncBusyError, SyncMode, SyncRun, SyncSource, TikTokUserInfo, VideoSnapshot } from './syncTypes';

export interface SyncState {
    username: string;
    active_run_id: string | null;
    lease_expires_at: Date | string | null;
    older_cursor: string | null;
    older_due_at: Date | string;
    last_successful_at: Date | string | null;
    last_sweep_completed_at: Date | string | null;
    last_daily_sync_date: Date | string | null;
}

export type LegacyFence = (query: DatabaseQuery, username: string, operation: 'acquire' | 'write') => Promise<void>;

export class SyncStore {
    constructor(private db: Database, private fence?: LegacyFence) {}

    async acquire(username: string, source: SyncSource, mode: SyncMode) {
        return this.db.transaction(async query => {
            await this.fence?.(query, username, 'acquire');
            const id = randomUUID();
            const date = reportingDate();
            const dailyDate = source === 'cron' || source === 'scheduler' ? date : null;
            const state = await query<SyncState>(`
                INSERT INTO channel_sync_state(username,active_run_id,lease_expires_at)
                VALUES($1,$2,clock_timestamp()+INTERVAL '2 minutes')
                ON CONFLICT(username) DO UPDATE SET active_run_id=$2,lease_expires_at=clock_timestamp()+INTERVAL '2 minutes'
                WHERE (channel_sync_state.active_run_id IS NULL OR channel_sync_state.lease_expires_at <= clock_timestamp())
                  AND ($3::date IS NULL OR channel_sync_state.last_daily_sync_date IS DISTINCT FROM $3::date)
                RETURNING *`, [username, id, dailyDate]);
            if (!state.rows.length) {
                const existing = await query(`SELECT last_daily_sync_date::text FROM channel_sync_state WHERE username=$1`, [username]);
                if (dailyDate && existing.rows[0]?.last_daily_sync_date === dailyDate) return null;
                throw new SyncBusyError();
            }
            // A crashed worker may leave a running row. Reconcile it only after taking its expired lease.
            await query(`UPDATE sync_runs SET status=CASE WHEN profile_saved OR videos_processed>0 THEN 'partial' ELSE 'failed' END,
                finished_at=clock_timestamp(),error_code='INTERRUPTED',error_message='งานก่อนหน้าหยุดทำงานก่อนเสร็จ'
                WHERE username=$1 AND status='running'`, [username]);
            await query(`INSERT INTO sync_runs(id,username,source,mode,report_date) VALUES($1,$2,$3,$4,$5)`, [id, username, source, mode, date]);
            return { id, state: state.rows[0] };
        });
    }

    private async leased<T>(username: string, id: string, work: (query: DatabaseQuery) => Promise<T>): Promise<T> {
        return this.db.transaction(async query => {
            await this.fence?.(query, username, 'write');
            // This row lock fences all writes, including a worker returning after its lease was replaced.
            const lease = await query(`UPDATE channel_sync_state SET lease_expires_at=clock_timestamp()+INTERVAL '2 minutes'
                WHERE username=$1 AND active_run_id=$2 AND lease_expires_at>clock_timestamp() RETURNING username`, [username, id]);
            if (!lease.rows.length) throw new LeaseLostError();
            return work(query);
        });
    }

    async requestStarted(username: string, id: string) {
        await this.leased(username, id, query => query('UPDATE sync_runs SET api_requests=api_requests+1 WHERE id=$1', [id]));
    }

    async saveProfile(username: string, id: string, profile: TikTokUserInfo) {
        return this.leased(username, id, async query => {
            const channel = await query<{ id: number }>(`INSERT INTO channels(username,display_name,avatar_url,is_verified) VALUES($1,$2,$3,$4)
                ON CONFLICT(username) DO UPDATE SET display_name=EXCLUDED.display_name,avatar_url=EXCLUDED.avatar_url,is_verified=EXCLUDED.is_verified RETURNING id`,
                [username, profile.displayName, profile.avatarUrl, profile.isVerified]);
            await query(`INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date) VALUES($1,$2,$3,$4,$5)
                ON CONFLICT(channel_id,record_date) DO UPDATE SET followers=EXCLUDED.followers,total_likes=EXCLUDED.total_likes,
                video_count=EXCLUDED.video_count,fetched_at=clock_timestamp()`,
                [channel.rows[0].id, profile.followers, profile.likes, profile.videoCount, reportingDate()]);
            await query('UPDATE sync_runs SET profile_saved=TRUE WHERE id=$1', [id]);
            return channel.rows[0].id;
        });
    }

    async saveVideo(username: string, id: string, channelId: number, video: VideoSnapshot) {
        await this.leased(username, id, async query => {
            const saved = await query<{ id: number }>(`INSERT INTO videos(channel_id,video_id,caption,cover_url,duration,posted_at)
                VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(video_id) DO UPDATE SET caption=EXCLUDED.caption,cover_url=EXCLUDED.cover_url,
                duration=EXCLUDED.duration WHERE videos.channel_id=EXCLUDED.channel_id RETURNING id`,
                [channelId, video.videoId, video.caption, video.coverUrl, video.duration, video.postedAt]);
            if (!saved.rows.length) throw new Error('Video channel mismatch');
            await query(`INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites) VALUES($1,$2,$3,$4,$5,$6)`,
                [saved.rows[0].id, video.views, video.likes, video.comments, video.shares, video.favorites]);
            await query('UPDATE sync_runs SET videos_processed=videos_processed+1 WHERE id=$1', [id]);
        });
    }

    async pageSaved(username: string, id: string) {
        await this.leased(username, id, query => query('UPDATE sync_runs SET pages_processed=pages_processed+1 WHERE id=$1', [id]));
    }

    async cursorSaved(username: string, id: string, cursor: string | null, complete: boolean, cooldownHours: number) {
        await this.leased(username, id, async query => {
            await query(`UPDATE channel_sync_state SET older_cursor=$3,
                older_due_at=CASE WHEN $4 THEN clock_timestamp()+($5::int * INTERVAL '1 hour') ELSE clock_timestamp() END WHERE username=$1 AND active_run_id=$2`,
                [username, id, cursor, complete, cooldownHours]);
            if (complete) await query('UPDATE sync_runs SET sweep_completed=TRUE WHERE id=$1', [id]);
        });
    }

    async finish(username: string, id: string, error?: { code: string; message: string }) {
        return this.leased(username, id, async query => {
            const result = await query<SyncRun>(`UPDATE sync_runs SET
                status=CASE WHEN $2::text IS NULL THEN 'succeeded' WHEN profile_saved OR videos_processed>0 THEN 'partial' ELSE 'failed' END,
                finished_at=clock_timestamp(),error_code=$2,error_message=$3 WHERE id=$1 RETURNING *`, [id, error?.code ?? null, error?.message ?? null]);
            const run = result.rows[0];
            await query(`UPDATE channel_sync_state SET active_run_id=NULL,lease_expires_at=NULL,
                last_successful_at=CASE WHEN $3 THEN $4 ELSE last_successful_at END,
                last_sweep_completed_at=CASE WHEN $3 AND $5 THEN $4 ELSE last_sweep_completed_at END,
                last_daily_sync_date=CASE WHEN $3 AND $6 THEN $7::date ELSE last_daily_sync_date END
                WHERE username=$1 AND active_run_id=$2`,
                [username, id, run.status === 'succeeded', run.finished_at, run.sweep_completed, run.source === 'cron' || run.source === 'scheduler', run.report_date]);
            return run;
        });
    }

    async status(username: string) {
        const state = await this.db.query<SyncState>('SELECT * FROM channel_sync_state WHERE username=$1', [username]);
        const runs = await this.db.query<SyncRun>('SELECT * FROM sync_runs WHERE username=$1 ORDER BY started_at DESC,id DESC LIMIT 10', [username]);
        const row = state.rows[0];
        const running = Boolean(row?.active_run_id && row.lease_expires_at && new Date(row.lease_expires_at).getTime() > Date.now());
        return { state: row ?? null, running, history: runs.rows.map(run => run.status === 'running' && (!running || run.id !== row?.active_run_id)
            ? { ...run, status: run.profile_saved || (run.videos_processed ?? 0) > 0 ? 'partial' as const : 'failed' as const, error_code: 'INTERRUPTED', error_message: 'งานอัปเดตหยุดทำงานก่อนเสร็จ' } : run) };
    }
}
