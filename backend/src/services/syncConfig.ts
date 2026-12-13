export interface SyncConfig {
    schedulerMode: 'internal' | 'external' | 'off';
    schedule: string;
    olderPages: number;
    backfillPages: number;
    delayMs: number;
    olderRefreshHours: number;
}

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number) {
    if (env[key] === undefined) return fallback;
    const value = Number(env[key]);
    if (!/^\d+$/.test(env[key]!) || !Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
    return value;
}

export function readSyncConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
    const schedulerMode = env.SYNC_SCHEDULER_MODE ?? 'internal';
    if (!['internal', 'external', 'off'].includes(schedulerMode)) throw new Error('Invalid SYNC_SCHEDULER_MODE');
    return {
        schedulerMode: schedulerMode as SyncConfig['schedulerMode'],
        schedule: env.SYNC_CRON_SCHEDULE || '5 0 * * *',
        olderPages: integer(env, 'SYNC_OLDER_PAGES_PER_RUN', 2, 0, 10),
        backfillPages: integer(env, 'SYNC_BACKFILL_PAGES_PER_RUN', 5, 1, 20),
        delayMs: integer(env, 'SYNC_REQUEST_DELAY_MS', 1500, 0, 10000),
        olderRefreshHours: integer(env, 'SYNC_OLDER_REFRESH_HOURS', 24, 1, 720),
    };
}

export function normalizeUsername(value: unknown): string {
    if (typeof value !== 'string') throw new Error('Invalid TikTok username');
    const username = value.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_.]{1,100}$/.test(username)) throw new Error('Invalid TikTok username');
    return username;
}
