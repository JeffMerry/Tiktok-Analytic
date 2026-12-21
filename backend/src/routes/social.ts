import { Router, type Request, type Response } from 'express';
import db, { type DatabaseQuery } from '../config/db';
import { reportingDate } from '../services/reporting';
import { shiftDate } from '../services/overviewModel';
import { normalizeHandle } from '../services/syncConfig';
import { PLATFORMS, type Platform } from '../services/syncTypes';

/**
 * Read API for any platform in the social schema: /social/:platform/:handle and /social/:platform/:handle/posts.
 * TikTok keeps its richer reports under /analytics; these serve YouTube now and Instagram/Facebook later.
 * Counters are returned as stored (BIGINT may arrive as a decimal string); NULL means the platform did not report it.
 */
const SORTS: Record<string, string> = {
    published_at: 'p.published_at', views: 's.views', likes: 's.likes', comments: 's.comments',
};
// Matches social.retention_days(); data past it is never served even if the cleanup has not run yet.
const RETENTION_DAYS: Partial<Record<Platform, number>> = { youtube: 29 };
const HISTORY_DAYS = 90;
const PAGE_SIZE = 30;

interface Target { platform: Platform; handle: string; since: Date | null }

export function createSocialRouter(query: DatabaseQuery = (text, params) => db.query(text, params), options: { now?: () => Date } = {}) {
    const router = Router();
    const now = options.now ?? (() => new Date());

    const target = (req: Request, res: Response): Target | null => {
        const platform = String(req.params.platform) as Platform;
        if (!PLATFORMS.includes(platform)) { res.status(404).json({ status: 'Error', message: 'ไม่รองรับแพลตฟอร์มนี้' }); return null; }
        let handle: string;
        try { handle = normalizeHandle(req.params.handle, platform); }
        catch { res.status(400).json({ status: 'Error', message: 'ชื่อบัญชีไม่ถูกต้อง' }); return null; }
        const days = RETENTION_DAYS[platform];
        return { platform, handle, since: days ? new Date(now().getTime() - days * 86400000) : null };
    };
    const failed = (res: Response) => res.status(500).json({ status: 'Error', message: 'อ่านข้อมูลไม่สำเร็จ' });

    router.get('/:platform/:handle', async (req, res) => {
        const t = target(req, res);
        if (!t) return;
        try {
            const account = await query<{ id: number }>(`SELECT id, platform, handle, platform_id, display_name, COALESCE(stored_avatar_url, avatar_url) AS avatar_url, is_verified
                FROM social.accounts WHERE platform=$1 AND handle=$2`, [t.platform, t.handle]);
            const row = account.rows[0];
            if (!row) { res.status(404).json({ status: 'Error', message: 'ไม่พบบัญชีในระบบ' }); return; }
            const from = shiftDate(reportingDate(now()), -(HISTORY_DAYS - 1));
            const history = await query(`SELECT date::text AS date, fetched_at, followers, likes, views, posts_count
                FROM social.account_snapshots WHERE account_id=$1 AND date >= $2::date AND ($3::timestamptz IS NULL OR fetched_at > $3)
                ORDER BY date`, [row.id, from, t.since]);
            const posts = await query<{ tracked: number; measured_at: string | null }>(`SELECT COUNT(*)::int AS tracked, max(s.fetched_at) AS measured_at
                FROM social.posts p LEFT JOIN LATERAL (SELECT fetched_at FROM social.post_snapshots WHERE post_id=p.id
                    AND ($2::timestamptz IS NULL OR fetched_at > $2) ORDER BY date DESC LIMIT 1) s ON true
                WHERE p.account_id=$1 AND ($2::timestamptz IS NULL OR p.last_seen_at > $2)`, [row.id, t.since]);
            res.json({ status: 'Success', data: {
                account: row,
                latest: history.rows.at(-1) ?? null,
                history: history.rows,
                postsTracked: posts.rows[0].tracked,
                postsMeasuredAt: posts.rows[0].measured_at,
                retentionDays: RETENTION_DAYS[t.platform] ?? null,
            } });
        } catch { failed(res); }
    });

    router.get('/:platform/:handle/posts', async (req, res) => {
        const t = target(req, res);
        if (!t) return;
        const page = /^\d{1,4}$/.test(String(req.query.page ?? '1')) ? Math.max(1, Number(req.query.page ?? 1)) : 1;
        const sort = SORTS[String(req.query.sortBy)] ?? SORTS.published_at;
        const order = String(req.query.order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
        try {
            const account = await query<{ id: number }>('SELECT id FROM social.accounts WHERE platform=$1 AND handle=$2', [t.platform, t.handle]);
            if (!account.rows[0]) { res.status(404).json({ status: 'Error', message: 'ไม่พบบัญชีในระบบ' }); return; }
            const filter = `p.account_id=$1 AND ($2::timestamptz IS NULL OR p.last_seen_at > $2)`;
            const total = await query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM social.posts p WHERE ${filter}`, [account.rows[0].id, t.since]);
            // The latest snapshot of each post; posts with no snapshot inside retention still list with NULL counters.
            const rows = await query(`SELECT p.platform_post_id AS post_id, p.format, p.caption, p.url, COALESCE(p.stored_cover_url, p.thumbnail_url) AS thumbnail_url, p.duration_sec,
                    p.published_at, (p.published_at AT TIME ZONE 'Asia/Bangkok')::date::text AS published_date,
                    s.date::text AS record_date, s.fetched_at, s.views, s.likes, s.comments, s.shares, s.saves
                FROM social.posts p
                LEFT JOIN LATERAL (SELECT * FROM social.post_snapshots WHERE post_id=p.id AND ($2::timestamptz IS NULL OR fetched_at > $2)
                    ORDER BY date DESC LIMIT 1) s ON true
                WHERE ${filter}
                ORDER BY ${sort} ${order} NULLS LAST, p.id DESC LIMIT $3 OFFSET $4`,
                [account.rows[0].id, t.since, PAGE_SIZE, (page - 1) * PAGE_SIZE]);
            res.json({ status: 'Success', data: rows.rows,
                pagination: { total: total.rows[0].count, page, limit: PAGE_SIZE, totalPages: Math.ceil(total.rows[0].count / PAGE_SIZE) } });
        } catch { failed(res); }
    });

    return router;
}
