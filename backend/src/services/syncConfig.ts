export interface SyncConfig {
    schedulerMode: 'internal' | 'external' | 'off';
    schedule: string;
    olderPages: number;
    backfillPages: number;
    delayMs: number;
    olderRefreshHours: number;
    /** Extra random wait, 0..delayJitterMs, added to delayMs between upstream calls. */
    delayJitterMs: number;
    /** Manual refreshes list clips at most this often; in between they refresh the profile only. 0 = always. */
    manualPostsEveryHours: number;
    /** The scheduled run starts after a random 0..startJitterMinutes wait. */
    startJitterMinutes: number;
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
        delayJitterMs: 0,
        manualPostsEveryHours: 0,
        startJitterMinutes: integer(env, 'SYNC_START_JITTER_MINUTES', 0, 0, 180),
    };
}

// TikTok allows letters, digits, _ and .; YouTube handles may also contain - and letters of any script, such as Thai.
const HANDLE_PATTERNS: Record<string, RegExp> = {
    tiktok: /^[a-z0-9_.]{1,100}$/,
    youtube: /^[\p{L}\p{M}\p{N}_.-]{3,100}$/u,
    instagram: /^[a-z0-9_.]{1,30}$/,
    facebook: /^[a-z0-9.]{1,100}$/,
};

/** Lower-case handle without @, or an error when it does not fit the platform's handle rules. */
export function normalizeHandle(value: unknown, platform = 'tiktok'): string {
    const pattern = HANDLE_PATTERNS[platform];
    if (typeof value !== 'string' || !pattern) throw new Error('Invalid handle');
    const handle = value.normalize('NFC').trim().replace(/^@/, '').toLowerCase();
    if (!pattern.test(handle)) throw new Error('Invalid handle');
    return handle;
}

export function normalizeUsername(value: unknown): string {
    return normalizeHandle(value, 'tiktok');
}
