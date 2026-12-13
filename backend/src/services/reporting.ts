export const REPORTING_TIME_ZONE = 'Asia/Bangkok';

export function reportingDate(now = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: REPORTING_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
}

export function parseDays(value: unknown): number {
    if (value === undefined) return 30;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('days must be an integer from 1 to 365');
    const days = Number(value);
    if (days < 1 || days > 365) throw new Error('days must be an integer from 1 to 365');
    return days;
}

export interface HistoryRow {
    record_date: string;
    followers: number | string;
    total_likes: number | string;
    video_count: number | string;
    total_views: number | string | null;
}

export function summarize(first: number | null, last: number | null) {
    const diff = first === null || last === null ? null : last - first;
    return {
        current: last,
        diff,
        percent: diff === null || first === null || first === 0 ? null : Number((diff / first * 100).toFixed(2)),
    };
}

export function buildGrowth(rows: HistoryRow[], days: number) {
    const chartData = rows.map(row => {
        // DATE is selected as text; never reinterpret a calendar date in the host timezone.
        const date = new Date(`${row.record_date}T00:00:00+07:00`);
        return {
            date: row.record_date,
            label: date.toLocaleDateString('th-TH', { timeZone: REPORTING_TIME_ZONE, day: 'numeric', month: 'short' }),
            fullLabel: date.toLocaleDateString('th-TH', { timeZone: REPORTING_TIME_ZONE, day: 'numeric', month: 'long', year: 'numeric' }),
            followers: Number(row.followers), likes: Number(row.total_likes), videoCount: Number(row.video_count),
            views: row.total_views === null ? null : Number(row.total_views),
        };
    });
    const first = chartData.length >= 2 ? chartData[0] : undefined;
    const last = chartData.at(-1);
    const metric = (key: 'followers' | 'likes' | 'videoCount' | 'views') => summarize(first?.[key] ?? null, last?.[key] ?? null);
    return {
        days, timeZone: REPORTING_TIME_ZONE, chartData,
        coverage: { firstDate: first?.date ?? last?.date ?? null, lastDate: last?.date ?? null, observedDays: chartData.length },
        summary: {
            periodText: `สรุปการเติบโต ${days} วัน`,
            comparisonText: first && last ? `เทียบ ${first.label} – ${last.label}` : 'ข้อมูลย้อนหลังไม่เพียงพอ',
            followers: metric('followers'), likes: metric('likes'), videoCount: metric('videoCount'), views: metric('views'),
        },
    };
}
