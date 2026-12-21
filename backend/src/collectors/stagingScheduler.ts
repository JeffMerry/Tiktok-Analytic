import cron from 'node-cron';
import type { DatabaseQuery } from '../config/db';
import { REPORTING_TIME_ZONE } from '../services/reporting';
import type { StageBinding, StagingCollection } from './stagingCollection';
import { CollectorError } from './types';

export const STAGING_COLLECTOR_CRON = '5 0 * * *';
export const STAGING_OLD_VIDEOS_CRON = '25 0 * * *';
const cycleLock = 72613137;
const busyConnections = new WeakSet<DatabaseQuery>();

type JobReport = Awaited<ReturnType<StagingCollection['run']>>;
type ScheduledAccount = {
    binding: StageBinding;
    collection: Pick<StagingCollection, 'run'>;
};

export type StagingCycle = {
    scheduledFor: string;
    skipped: 'IN_PROCESS_BUSY' | 'DATABASE_BUSY' | null;
    accounts: { platform: StageBinding['platform']; handle: string; discovery?: JobReport; daily?: JobReport; oldVideos?: JobReport; error: string | null }[];
};

interface Options {
    schedule?: string;
    limit?: number;
    oldVideos?: boolean;
    reportingTime?: () => Date;
    onCycle?: (cycle: StagingCycle) => void;
    onError?: () => void;
    onOverlap?: () => void;
}

/** Runs only from a local staging entry point with its own pinned PostgreSQL connection. */
export function createStagingScheduler(query: DatabaseQuery, accounts: readonly ScheduledAccount[], options: Options = {}) {
    const schedule = options.schedule ?? (options.oldVideos ? STAGING_OLD_VIDEOS_CRON : STAGING_COLLECTOR_CRON);
    const limit = options.limit ?? 2;
    if (!cron.validate(schedule) || !Number.isInteger(limit) || limit < 1 || limit > 10 || !accounts.length) {
        throw new Error('Invalid local collector schedule');
    }
    let active: Promise<StagingCycle> | undefined;
    let closed = false;

    async function execute(result: StagingCycle, time: Date) {
        const lock = await query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1::bigint) acquired', [cycleLock]);
        if (!lock.rows[0]?.acquired) {
            result.skipped = 'DATABASE_BUSY';
            return result;
        }
        try {
            for (const { binding, collection } of accounts) {
                const account: StagingCycle['accounts'][number] = { platform: binding.platform, handle: binding.handle, error: null };
                result.accounts.push(account);
                try {
                    if (options.oldVideos) {
                        account.oldVideos = await collection.run('old-videos', limit, time);
                        account.error = account.oldVideos.error;
                    } else {
                        account.discovery = await collection.run('discovery', limit, time);
                        account.error = account.discovery.error;
                        if (!account.error) {
                            account.daily = await collection.run('daily', limit, time);
                            account.error = account.daily.error;
                        }
                    }
                } catch (error) {
                    account.error = error instanceof CollectorError ? error.code : 'STAGING_JOB_FAILED';
                }
            }
            return result;
        } finally {
            await query('SELECT pg_advisory_unlock($1::bigint)', [cycleLock]);
        }
    }

    async function runNow(time = new Date()): Promise<StagingCycle> {
        if (closed) throw new Error('Local collector scheduler is stopped');
        const result: StagingCycle = { scheduledFor: time.toISOString(), skipped: null, accounts: [] };
        if (busyConnections.has(query)) return { ...result, skipped: 'IN_PROCESS_BUSY' };
        busyConnections.add(query);
        active = execute(result, time);
        try { return await active; }
        finally {
            active = undefined;
            busyConnections.delete(query);
        }
    }

    const task = cron.createTask(schedule, async context => {
        try {
            // Use the same date for every job in the tick, even if it spans midnight.
            const cycle = await runNow(options.reportingTime?.() ?? context.date);
            options.onCycle?.(cycle);
        } catch { options.onError?.(); }
    }, { timezone: REPORTING_TIME_ZONE, noOverlap: true });
    if (options.onOverlap) task.on('execution:overlap', options.onOverlap);

    return {
        runNow,
        start: () => task.start(),
        nextRun: () => task.getNextRun(),
        stop: async () => {
            closed = true;
            await task.destroy();
            await active;
        },
    };
}
