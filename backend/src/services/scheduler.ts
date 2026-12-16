import cron from 'node-cron';
import db, {type DatabaseQuery} from '../config/db';
import { syncService } from './syncRuntime';
import type { SyncService } from './syncService';

export async function syncAllChannels(service: Pick<SyncService, 'run'> = syncService, query: DatabaseQuery = db.query) {
    const channels = await query<{ username: string }>('SELECT username FROM channels ORDER BY id');
    for (const channel of channels.rows) {
        try {
            const result = await service.run(channel.username, 'scheduler', 'rotating');
            console.log(`[Sync] ${channel.username}: ${result.skipped ? 'already synced today' : result.run?.status}`);
        } catch {
            // One channel's failure or active manual sync must not stop the other channels.
            console.error(`[Sync] ${channel.username}: unavailable or already running; check sync history`);
        }
    }
}

export function startCronJobs(service = syncService, query: DatabaseQuery = db.query) {
    const { schedulerMode, schedule } = service.config;
    if (!cron.validate(schedule)) throw new Error('Invalid SYNC_CRON_SCHEDULE');
    if (schedulerMode !== 'internal') {
        console.log(`[Scheduler] mode=${schedulerMode}; internal scheduler disabled`);
        return null;
    }
    console.log(`[Scheduler] ${schedule} Asia/Bangkok; external cron disabled`);
    const run = async () => {
        try { await syncAllChannels(service, query); }
        catch { console.error('[Scheduler] Cannot read tracked channels'); }
    };
    const task = cron.schedule(schedule, run, { timezone: 'Asia/Bangkok', noOverlap: true });
    // Catch up once after a restart; the database deduplicates successful daily work across processes.
    void run();
    return task;
}
