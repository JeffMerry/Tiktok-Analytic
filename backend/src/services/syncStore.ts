import { randomUUID } from 'crypto';
import type { Database, DatabaseQuery } from '../config/db';
import { reportingDate } from './reporting';
import { type AccountProfile, LeaseLostError, type Platform, type PostSnapshot, SyncBusyError, type SyncMode, type SyncRun, type SyncSource } from './syncTypes';

export interface SyncState {
    account_id: number;
    active_run_id: string | null;
    lease_expires_at: Date | string | null;
    cursor: string | null;
    cursor_due_at: Date | string;
    last_success_at: Date | string | null;
    last_full_scan_at: Date | string | null;
    last_daily_date: Date | string | null;
}

// Keeps the run fields the status API and dashboard already use.
const RUN_COLUMNS = `r.id, a.handle AS username, r.source, r.mode, r.status, r.report_date::text AS report_date, r.started_at, r.finished_at,
    r.profile_saved, r.posts_processed AS videos_processed, r.pages_processed, r.api_requests, r.sweep_completed, r.error_code, r.error_message`;

/** Durable sync state for the accounts of one platform in the social schema. */
export class SyncStore {
    /** leaseMinutes must outlast the slowest single upstream call (Apify actors can take a few minutes). */
    constructor(private db: Database, readonly platform: Platform, private leaseMinutes = 2) {}

    async acquire(handle: string, source: SyncSource, mode: SyncMode) {
        return this.db.transaction(async query => {
            const id = randomUUID();
            const date = reportingDate();
            const dailyDate = source === 'cron' || source === 'scheduler' ? date : null;
            // An account is created on its first sync request; the profile fills in its details.
            await query(`INSERT INTO social.accounts(platform,handle) VALUES($1,$2) ON CONFLICT(platform,handle) DO NOTHING`, [this.platform, handle]);
            const account = (await query<{ id: number }>(`SELECT id FROM social.accounts WHERE platform=$1 AND handle=$2`, [this.platform, handle])).rows[0];
            const state = await query<SyncState>(`
                INSERT INTO social.sync_state(account_id,active_run_id,lease_expires_at)
                VALUES($1,$2,clock_timestamp()+($4::int * INTERVAL '1 minute'))
                ON CONFLICT(account_id) DO UPDATE SET active_run_id=$2,lease_expires_at=clock_timestamp()+($4::int * INTERVAL '1 minute')
                WHERE (social.sync_state.active_run_id IS NULL OR social.sync_state.lease_expires_at <= clock_timestamp())
                  AND ($3::date IS NULL OR social.sync_state.last_daily_date IS DISTINCT FROM $3::date)
                RETURNING *`, [account.id, id, dailyDate, this.leaseMinutes]);
            if (!state.rows.length) {
                const existing = await query<{ last_daily_date: string | null }>(`SELECT last_daily_date::text FROM social.sync_state WHERE account_id=$1`, [account.id]);
                if (dailyDate && existing.rows[0]?.last_daily_date === dailyDate) return null;
                throw new SyncBusyError();
            }
            // A crashed worker may leave a running row. Reconcile it only after taking its expired lease.
            await query(`UPDATE social.sync_runs SET status=CASE WHEN profile_saved OR posts_processed>0 THEN 'partial' ELSE 'failed' END,
                finished_at=clock_timestamp(),error_code='INTERRUPTED',error_message='งานก่อนหน้าหยุดทำงานก่อนเสร็จ'
                WHERE account_id=$1 AND status='running'`, [account.id]);
            await query(`INSERT INTO social.sync_runs(id,account_id,source,mode,report_date) VALUES($1,$2,$3,$4,$5)`, [id, account.id, source, mode, date]);
            return { id, accountId: account.id, state: state.rows[0] };
        });
    }

    /** Every write first proves this run still owns the account's lease, inside the same transaction. */
    private async leased<T>(accountId: number, runId: string, work: (query: DatabaseQuery) => Promise<T>): Promise<T> {
        return this.db.transaction(async query => {
            const lease = await query(`UPDATE social.sync_state SET lease_expires_at=clock_timestamp()+($3::int * INTERVAL '1 minute')
                WHERE account_id=$1 AND active_run_id=$2 AND lease_expires_at>clock_timestamp() RETURNING account_id`, [accountId, runId, this.leaseMinutes]);
            if (!lease.rows.length) throw new LeaseLostError();
            return work(query);
        });
    }

    async requestStarted(accountId: number, runId: string) {
        await this.leased(accountId, runId, query => query('UPDATE social.sync_runs SET api_requests=api_requests+1 WHERE id=$1', [runId]));
    }

    async saveProfile(accountId: number, runId: string, profile: AccountProfile) {
        await this.leased(accountId, runId, async query => {
            await query(`UPDATE social.accounts SET display_name=COALESCE($2,display_name),avatar_url=COALESCE($3,avatar_url),is_verified=$4,platform_id=COALESCE($5,platform_id) WHERE id=$1`,
                [accountId, profile.displayName, profile.avatarUrl, profile.isVerified, profile.platformId ?? null]);
            await query(`INSERT INTO social.account_snapshots(account_id,date,fetched_at,followers,likes,views,posts_count,extra)
                VALUES($1,$2,clock_timestamp(),$3,$4,$5,$6,$7)
                ON CONFLICT(account_id,date) DO UPDATE SET fetched_at=EXCLUDED.fetched_at,followers=EXCLUDED.followers,likes=EXCLUDED.likes,
                views=EXCLUDED.views,posts_count=EXCLUDED.posts_count,extra=EXCLUDED.extra`,
                [accountId, reportingDate(), profile.followers, profile.likes, profile.views ?? null, profile.postsCount, profile.extra ?? {}]);
            await query('UPDATE social.sync_runs SET profile_saved=TRUE WHERE id=$1', [runId]);
        });
    }

    async savePost(accountId: number, runId: string, post: PostSnapshot) {
        await this.leased(accountId, runId, async query => {
            const saved = await query<{ id: number }>(`INSERT INTO social.posts(account_id,platform_post_id,format,caption,url,thumbnail_url,duration_sec,published_at)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(account_id,platform_post_id) DO UPDATE SET caption=EXCLUDED.caption,
                url=COALESCE(EXCLUDED.url,social.posts.url),thumbnail_url=EXCLUDED.thumbnail_url,duration_sec=EXCLUDED.duration_sec,
                published_at=COALESCE(EXCLUDED.published_at,social.posts.published_at),last_seen_at=now(),
                format=CASE WHEN EXCLUDED.format='unknown' THEN social.posts.format ELSE EXCLUDED.format END RETURNING id`,
                [accountId, post.postId, post.format ?? 'unknown', post.caption, post.url ?? null, post.thumbnailUrl, post.duration, post.publishedAt]);
            await query(`INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes,comments,shares,saves,extra)
                VALUES($1,$2,clock_timestamp(),$3,$4,$5,$6,$7,$8)
                ON CONFLICT(post_id,date) DO UPDATE SET fetched_at=EXCLUDED.fetched_at,views=EXCLUDED.views,likes=EXCLUDED.likes,
                comments=EXCLUDED.comments,shares=EXCLUDED.shares,saves=EXCLUDED.saves,extra=EXCLUDED.extra`,
                [saved.rows[0].id, reportingDate(), post.views, post.likes, post.comments, post.shares, post.saves, post.extra ?? {}]);
            await query('UPDATE social.sync_runs SET posts_processed=posts_processed+1 WHERE id=$1', [runId]);
        });
    }

    async pageSaved(accountId: number, runId: string) {
        await this.leased(accountId, runId, query => query('UPDATE social.sync_runs SET pages_processed=pages_processed+1 WHERE id=$1', [runId]));
    }

    async cursorSaved(accountId: number, runId: string, cursor: string | null, complete: boolean, cooldownHours: number) {
        await this.leased(accountId, runId, async query => {
            await query(`UPDATE social.sync_state SET cursor=$3,
                cursor_due_at=CASE WHEN $4 THEN clock_timestamp()+($5::int * INTERVAL '1 hour') ELSE clock_timestamp() END
                WHERE account_id=$1 AND active_run_id=$2`, [accountId, runId, cursor, complete, cooldownHours]);
            if (complete) await query('UPDATE social.sync_runs SET sweep_completed=TRUE WHERE id=$1', [runId]);
        });
    }

    async finish(accountId: number, runId: string, error?: { code: string; message: string }) {
        return this.leased(accountId, runId, async query => {
            await query(`UPDATE social.sync_runs SET
                status=CASE WHEN $2::text IS NULL THEN 'succeeded' WHEN profile_saved OR posts_processed>0 THEN 'partial' ELSE 'failed' END,
                finished_at=clock_timestamp(),error_code=$2,error_message=$3 WHERE id=$1`, [runId, error?.code ?? null, error?.message ?? null]);
            const run = (await query<SyncRun>(`SELECT ${RUN_COLUMNS} FROM social.sync_runs r JOIN social.accounts a ON a.id=r.account_id WHERE r.id=$1`, [runId])).rows[0];
            await query(`UPDATE social.sync_state SET active_run_id=NULL,lease_expires_at=NULL,
                last_success_at=CASE WHEN $3 THEN $4::timestamptz ELSE last_success_at END,
                last_full_scan_at=CASE WHEN $3 AND $5 THEN $4::timestamptz ELSE last_full_scan_at END,
                last_daily_date=CASE WHEN $3 AND $6 THEN $7::date ELSE last_daily_date END
                WHERE account_id=$1 AND active_run_id=$2`,
                [accountId, runId, run.status === 'succeeded', run.finished_at, run.sweep_completed, run.source === 'cron' || run.source === 'scheduler', run.report_date]);
            return run;
        });
    }

    /** When this account's clips were last listed successfully (a run that saved at least one page). */
    async lastPagesAt(accountId: number): Promise<Date | null> {
        const row = (await this.db.query<{ at: Date | null }>(`SELECT max(finished_at) AS at FROM social.sync_runs
            WHERE account_id=$1 AND pages_processed > 0`, [accountId])).rows[0];
        return row?.at ? new Date(row.at) : null;
    }

    async status(handle: string) {
        const state = await this.db.query<SyncState>(`SELECT s.* FROM social.sync_state s JOIN social.accounts a ON a.id=s.account_id
            WHERE a.platform=$1 AND a.handle=$2`, [this.platform, handle]);
        const runs = await this.db.query<SyncRun>(`SELECT ${RUN_COLUMNS} FROM social.sync_runs r JOIN social.accounts a ON a.id=r.account_id
            WHERE a.platform=$1 AND a.handle=$2 ORDER BY r.started_at DESC,r.id DESC LIMIT 10`, [this.platform, handle]);
        const row = state.rows[0];
        const running = Boolean(row?.active_run_id && row.lease_expires_at && new Date(row.lease_expires_at).getTime() > Date.now());
        return { state: row ?? null, running, history: runs.rows.map(run => run.status === 'running' && (!running || run.id !== row?.active_run_id)
            ? { ...run, status: run.profile_saved || (run.videos_processed ?? 0) > 0 ? 'partial' as const : 'failed' as const, error_code: 'INTERRUPTED', error_message: 'งานอัปเดตหยุดทำงานก่อนเสร็จ' } : run) };
    }
}
