import type { DatabaseQuery } from '../config/db';
import { SyncError } from './syncTypes';

export interface Cooldown {
    /** Throws UPSTREAM_COOLDOWN while the source is resting after a 429. */
    assertOpen(): Promise<void>;
    /** Records a 429: rest 6 hours, then 12, then 24 for every further consecutive 429. */
    blocked(): Promise<Date>;
    /** A successful call ends the streak. */
    succeeded(): Promise<void>;
}

export const COOLDOWN_HOURS = [6, 12, 24];

export class DatabaseCooldown implements Cooldown {
    constructor(private query: DatabaseQuery, private source: string) {}

    async assertOpen() {
        const row = (await this.query<{ blocked_until: Date }>(
            'SELECT blocked_until FROM social.upstream_cooldowns WHERE source=$1 AND blocked_until > now()', [this.source])).rows[0];
        if (row) {
            const until = new Date(row.blocked_until).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
            throw new SyncError('UPSTREAM_COOLDOWN', `TikTok เพิ่งจำกัดความถี่ ระบบพักการดึงข้อมูลถึง ${until}`);
        }
    }

    async blocked() {
        const row = (await this.query<{ blocked_until: Date }>(`
            INSERT INTO social.upstream_cooldowns(source, blocked_until, strikes) VALUES($1, now() + make_interval(hours => $2), 1)
            ON CONFLICT(source) DO UPDATE SET strikes = social.upstream_cooldowns.strikes + 1, updated_at = now(),
                blocked_until = now() + make_interval(hours => ($3::int[])[LEAST(social.upstream_cooldowns.strikes + 1, $4)])
            RETURNING blocked_until`, [this.source, COOLDOWN_HOURS[0], COOLDOWN_HOURS, COOLDOWN_HOURS.length])).rows[0];
        return new Date(row.blocked_until);
    }

    async succeeded() {
        await this.query('UPDATE social.upstream_cooldowns SET strikes = 0, updated_at = now() WHERE source=$1 AND strikes > 0', [this.source]);
    }
}

/** For collectors that need no cooldown, and for tests. */
export const noCooldown: Cooldown = { assertOpen: async () => {}, blocked: async () => new Date(), succeeded: async () => {} };
