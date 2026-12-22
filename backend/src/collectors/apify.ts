import { SyncError } from '../services/syncTypes';

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const API = 'https://api.apify.com/v2/';

/** Non-negative integer from an Apify counter (number or decimal string). Missing, hidden (-1) or malformed gives null. */
export function count(value: unknown): number | null {
    const n = typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : value;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function httpsUrl(value: unknown): string | null {
    return typeof value === 'string' && value.startsWith('https://') ? value : null;
}

/** One paid Apify call: the most it may charge and the slowest it may take. */
export interface ActorCall { actor: string; input: Json; maxChargeUsd: number; timeoutSecs: number }

export interface ApifyRunner { run(call: ActorCall): Promise<Json[]> }

/**
 * Runs Apify Store actors and returns their dataset items. Before each run it checks the account's
 * usage this billing cycle: a run that could push spend past the budget (or the plan's own limit)
 * minus the reserve is refused, so the daily sync never drains the credit in one go.
 */
export class ApifyClient implements ApifyRunner {
    constructor(private token: string, private budget: { monthlyUsd: number | null; reserveUsd: number },
        private fetcher: Fetch = (url, init) => fetch(url, init)) {
        if (!/^apify_api_[A-Za-z0-9]{20,80}$/.test(token)) throw new Error('Invalid APIFY_TOKEN');
    }

    private async request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
        try {
            return await this.fetcher(new URL(path, API), { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
                headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' } });
        } catch {
            throw new SyncError('UPSTREAM_UNAVAILABLE', 'เชื่อมต่อ Apify ไม่ได้');
        }
    }

    private static failure(status: number): SyncError {
        if (status === 401 || status === 403) return new SyncError('UPSTREAM_AUTH', 'Apify ปฏิเสธ token กรุณาตรวจ APIFY_TOKEN');
        if (status === 402) return new SyncError('BUDGET_EXHAUSTED', 'เครดิต Apify รอบนี้หมดแล้ว');
        if (status === 408) return new SyncError('UPSTREAM_UNAVAILABLE', 'Apify ทำงานนานเกินกำหนด');
        if (status === 429) return new SyncError('UPSTREAM_RATE_LIMIT', 'Apify จำกัดจำนวนคำขอชั่วคราว');
        return new SyncError('UPSTREAM_UNAVAILABLE', 'Apify ตอบกลับผิดปกติ');
    }

    /** Dollars still spendable this cycle under the budget, before the reserve. */
    async remainingUsd(): Promise<number> {
        const response = await this.request('users/me/limits', { method: 'GET' }, 15000);
        if (!response.ok) throw ApifyClient.failure(response.status);
        const data = ((await response.json()) as Json).data ?? {};
        const used = Number(data.current?.monthlyUsageUsd);
        const plan = Number(data.limits?.maxMonthlyUsageUsd);
        if (!Number.isFinite(used) || !Number.isFinite(plan)) throw new SyncError('INVALID_UPSTREAM_DATA', 'Apify ส่งข้อมูลการใช้งานไม่ครบ');
        return Math.min(plan, this.budget.monthlyUsd ?? plan) - used;
    }

    async run(call: ActorCall): Promise<Json[]> {
        const remaining = await this.remainingUsd();
        if (remaining - this.budget.reserveUsd < call.maxChargeUsd) {
            throw new SyncError('BUDGET_EXHAUSTED', `งบ Apify รอบนี้เหลือ $${Math.max(0, remaining).toFixed(2)} ไม่พอสำหรับรอบนี้ จะลองใหม่เมื่อเริ่มรอบบิลใหม่`);
        }
        const params = new URLSearchParams({ timeout: String(call.timeoutSecs), maxTotalChargeUsd: call.maxChargeUsd.toFixed(3), clean: 'true', format: 'json' });
        const response = await this.request(`acts/${call.actor.replace('/', '~')}/run-sync-get-dataset-items?${params}`,
            { method: 'POST', body: JSON.stringify(call.input) }, (call.timeoutSecs + 30) * 1000);
        if (!response.ok) throw ApifyClient.failure(response.status);
        const items = await response.json().catch(() => null);
        if (!Array.isArray(items)) throw new SyncError('INVALID_UPSTREAM_DATA', 'Apify ส่งผลลัพธ์ที่อ่านไม่ได้');
        return items as Json[];
    }
}
