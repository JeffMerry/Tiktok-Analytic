import cron from 'node-cron';
import db, {type DatabaseQuery} from '../config/db';
import { coverStore, syncServices } from './syncRuntime';
import type { SyncService } from './syncService';
import type { Platform } from './syncTypes';

type Services = Partial<Record<Platform, Pick<SyncService, 'run'>>>;

/** Daily sync of every active account whose platform has a collector. */
export async function syncAllAccounts(services: Services = syncServices, query: DatabaseQuery = db.query,
    covers: { run(): Promise<{ covers: number; failed: number; avatars: number }> } | null = coverStore) {
    const accounts = await query<{ platform: Platform; handle: string }>(
        'SELECT platform, handle FROM social.accounts WHERE is_active ORDER BY id');
    for (const account of accounts.rows) {
        const service = services[account.platform];
        if (!service) continue;
        try {
            const result = await service.run(account.handle, 'scheduler', 'rotating');
            console.log(`[Sync] ${account.platform}/${account.handle}: ${result.skipped ? 'already synced today' : result.run?.status}`);
        } catch {
            // One account's failure or active manual sync must not stop the others.
            console.error(`[Sync] ${account.platform}/${account.handle}: unavailable or already running; check sync history`);
        }
    }
    // YouTube data older than 29 days must go (YouTube API Services policy).
    await query('SELECT social.purge_expired()');
    // Copy covers while sync's links are fresh. A storage problem must not fail the sync itself.
    if (covers) {
        try {
            const stored = await covers.run();
            console.log(`[Covers] stored ${stored.covers}, unavailable ${stored.failed}, avatars ${stored.avatars}`);
        } catch (error) { console.error(`[Covers] ${error instanceof Error ? error.message : 'storage failed'}`); }
    }
}

export function startCronJobs(services: Services & { config: SyncService['config'] } = { ...syncServices, config: syncServices.tiktok!.config },
    query: DatabaseQuery = db.query, random: () => number = Math.random,
    wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
    const { schedulerMode, schedule } = services.config;
    if (!cron.validate(schedule)) throw new Error('Invalid SYNC_CRON_SCHEDULE');
    if (schedulerMode !== 'internal') {
        console.log(`[Scheduler] mode=${schedulerMode}; internal scheduler disabled`);
        return null;
    }
    console.log(`[Scheduler] ${schedule} Asia/Bangkok; external cron disabled`);
    const run = async () => {
        try { await syncAllAccounts(services, query); }
        catch { console.error('[Scheduler] Cannot read tracked accounts'); }
    };
    // A random start minute keeps the daily calls from arriving at exactly the same time every day.
    const scheduled = async () => {
        const minutes = Math.floor(random() * (services.config.startJitterMinutes + 1));
        if (minutes) {
            console.log(`[Scheduler] starting in ${minutes} min`);
            await wait(minutes * 60000);
        }
        await run();
    };
    const task = cron.schedule(schedule, scheduled, { timezone: 'Asia/Bangkok', noOverlap: true });
    // Catch up once after a restart; the database deduplicates successful daily work across processes.
    void run();
    return task;
}
