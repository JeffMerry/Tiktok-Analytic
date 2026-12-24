import { Router, type Request, type Response } from 'express';
import db, { type DatabaseQuery } from '../config/db';
import { reportingDate } from '../services/reporting';
import { shiftDate } from '../services/overviewModel';
import { normalizeHandle } from '../services/syncConfig';
import { PLATFORMS, type Platform } from '../services/syncTypes';
import { clipCovers, describeClip, groupClips, platformViews, postLink, TYPICAL_DAYS, type CalendarPost } from '../services/calendarModel';
import { type Curve, progress, RECENT_DAYS, REFERENCE_DAYS, REFERENCE_MIN } from '../services/earlyModel';
import { buildInsights, INSIGHT_DAYS, NEIGHBOUR_DAYS, rateClips, SETTLED_DAYS, spread, totalViews } from '../services/insightsModel';
import { chosenCreator, listCreators } from '../services/creators';
import { dailyGains, type Reading } from '../services/dailyModel';
import { buildLibrary, describeFound, LIBRARY_SORTS, searchKey, searchLibrary, type LibraryClip, type LibrarySort } from '../services/libraryModel';

/**
 * Read API for any platform in the social schema: /social/:platform/:handle and /social/:platform/:handle/posts.
 * TikTok keeps its richer reports under /analytics; these serve YouTube now and Instagram/Facebook later.
 * Counters are returned as stored (BIGINT may arrive as a decimal string); NULL means the platform did not report it.
 */
/**
 * Engagement rate = (likes + comments [+ shares]) / views × 100, from a post's latest snapshot.
 * Shares count only where the platform reports them publicly (TikTok, Facebook); there a post with
 * no share count is left out rather than counted as 0 shares. A post with no views, likes or
 * comments is never rated.
 */
export const COUNTS_SHARES: Record<Platform, boolean> = { tiktok: true, youtube: false, instagram: false, facebook: true };
const rateable = (snapshot: string, shares: string) =>
    `(${snapshot}.views > 0 AND ${snapshot}.likes IS NOT NULL AND ${snapshot}.comments IS NOT NULL AND (NOT ${shares} OR ${snapshot}.shares IS NOT NULL))`;
const interactions = (snapshot: string, shares: string) =>
    `(${snapshot}.likes + ${snapshot}.comments + CASE WHEN ${shares} THEN ${snapshot}.shares ELSE 0 END)`;
const postRate = (snapshot: string, shares: string) =>
    `CASE WHEN ${rateable(snapshot, shares)} THEN ROUND(${interactions(snapshot, shares)} * 100.0 / ${snapshot}.views, 2)::text END`;

const SORTS: Record<string, string> = {
    published_at: 'p.published_at', views: 's.views', likes: 's.likes', comments: 's.comments',
    engagement: `(${postRate('s', '$5::boolean')})::numeric`,
};
const OVERVIEW_DAYS = [7, 30, 90];
const OVERVIEW_MAX_DAYS = 366;
const isoDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value ? value : null;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
const TOP_POSTS = 5;
// Matches social.retention_days(); data past it is never served even if the cleanup has not run yet.
const RETENTION_DAYS: Partial<Record<Platform, number>> = { youtube: 29 };
const HISTORY_DAYS = 90;
const PAGE_SIZE = 30;
const LIBRARY_PAGE = 24;
/** How long the clip library is reused, so searching and paging do not read every post again. */
const LIBRARY_TTL = 60_000;

interface Target { platform: Platform; handle: string; since: Date | null }
interface FollowerRow { date: string; followers: string | number | null }

/** Followers gained from the last snapshot before `start` (or the first one in the period) to the last one up to `end`. */
function followerChange(rows: FollowerRow[], start: string, end: string) {
    const known = rows.filter(row => row.followers !== null && row.date >= shiftDate(start, -1) && row.date <= end);
    const from = known[0], to = known.at(-1);
    if (!from || !to || from.date >= to.date) return null;
    return { from: from.date, change: (BigInt(to.followers!) - BigInt(from.followers!)).toString() };
}

/** The next run of a plain daily Bangkok schedule ("M H * * *"), or null when sync is off or the schedule is anything else. */
export function nextDailyRun(at: Date, env: NodeJS.ProcessEnv = process.env): string | null {
    if ((env.SYNC_SCHEDULER_MODE ?? 'internal') === 'off') return null;
    const match = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec((env.SYNC_CRON_SCHEDULE || '5 0 * * *').trim());
    if (!match) return null;
    const minute = Number(match[1]), hour = Number(match[2]);
    if (minute > 59 || hour > 23) return null;
    const offset = 7 * 3600_000; // Bangkok has no daylight saving.
    const local = new Date(at.getTime() + offset);
    let next = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute) - offset;
    if (next <= at.getTime()) next += 86400_000;
    return new Date(next).toISOString();
}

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

    /**
     * Views gained from `start` to `end` (Bangkok dates), per day and in total, from consecutive snapshots of each post.
     * A snapshot adds what its post gained since the post's previous snapshot, when that one was taken no earlier than the
     * day before `start`; a post published inside the period adds all its views at its first snapshot. Anything else is
     * unmeasured: the post's earlier counter is unknown, or it went down (a platform correction), and nothing is guessed.
     * A gain is counted on the day it was measured, so a missed day shows up in the next measured day.
     */
    // Parameters: $1 account, $2 retention cutoff, $3 first and $4 last Bangkok date of the period.
    const gainSnapshots = `WITH s AS (
            SELECT ps.post_id, ps.date, ps.views, p.published_at,
                lag(ps.date) OVER w AS prev_date, lag(ps.views) OVER w AS prev_views
            FROM social.post_snapshots ps JOIN social.posts p ON p.id = ps.post_id
            WHERE p.account_id=$1 AND ps.date BETWEEN $3::date - 1 AND $4::date AND ($2::timestamptz IS NULL OR ps.fetched_at > $2)
            WINDOW w AS (PARTITION BY ps.post_id ORDER BY ps.date))`;
    const counted = `views IS NOT NULL AND ((prev_date IS NOT NULL AND prev_views IS NOT NULL AND views >= prev_views)
        OR (prev_date IS NULL AND published_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Bangkok')))`;
    const gained = `SUM(CASE WHEN prev_date IS NULL THEN views ELSE views - prev_views END) FILTER (WHERE ${counted})`;

    const viewGains = async (accountId: number, since: Date | null, start: string, end: string) => {
        const result = await query<{ date: string; views: string | null; measured: number; unmeasured: number }>(`${gainSnapshots}
            SELECT date::text AS date, ${gained}::text AS views,
                COUNT(*) FILTER (WHERE ${counted})::int AS measured, COUNT(*) FILTER (WHERE NOT (${counted}))::int AS unmeasured
            FROM s WHERE date >= $3::date GROUP BY date ORDER BY date`, [accountId, since, start, end]);
        const daily = result.rows.map(row => ({ ...row, views: row.views ?? '0' }));
        const measuredDays = daily.filter(row => row.measured > 0).length;
        return {
            views: measuredDays ? daily.reduce((sum, row) => sum + BigInt(row.views), BigInt(0)).toString() : null,
            measuredDays, unmeasured: daily.reduce((sum, row) => sum + row.unmeasured, 0), daily,
        };
    };

    /** The posts, old ones included, that gained the most views in the period, by the same rules as viewGains. */
    const topGainers = (accountId: number, since: Date | null, start: string, end: string) => query(`${gainSnapshots},
            g AS (SELECT post_id, ${gained} AS gained FROM s WHERE date >= $3::date GROUP BY post_id)
        SELECT p.platform_post_id AS post_id, p.format, p.caption, p.url, COALESCE(p.stored_cover_url, p.thumbnail_url) AS thumbnail_url,
            p.published_at, g.gained::text AS views_gained, latest.views
        FROM g JOIN social.posts p ON p.id = g.post_id
        LEFT JOIN LATERAL (SELECT views FROM social.post_snapshots WHERE post_id = p.id ORDER BY date DESC LIMIT 1) latest ON true
        WHERE g.gained > 0 ORDER BY g.gained DESC, p.id DESC LIMIT ${TOP_POSTS}`, [accountId, since, start, end]).then(result => result.rows);

    /** The channels to choose from. Reports take ?creator=<slug>; without it, or with an unknown one, they cover the first. */
    router.get('/creators', async (_req, res) => {
        try { res.json({ status: 'Success', data: (await listCreators(query)).map(({ slug, name, avatar_url }) => ({ slug, name, avatar_url })) }); }
        catch { failed(res); }
    });

    /**
     * When each active account of the chosen creator was last collected, for the sidebar. A run counts as running only while it is under two
     * hours old, so a crashed run does not look busy forever. `nextRunAt` is set only for a plain daily schedule ("M H * * *").
     */
    router.get('/collection', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const rows = await query<{ platform: Platform; handle: string; last_success_at: Date | null; latest_status: string | null; running: boolean }>(`
                SELECT a.platform, a.handle,
                    (SELECT MAX(r.finished_at) FROM social.sync_runs r WHERE r.account_id = a.id AND r.status IN ('succeeded', 'partial')) AS last_success_at,
                    latest.status AS latest_status,
                    COALESCE(latest.status = 'running' AND latest.started_at > $2::timestamptz - interval '2 hours', false) AS running
                FROM social.accounts a
                LEFT JOIN LATERAL (SELECT status, started_at FROM social.sync_runs WHERE account_id = a.id ORDER BY started_at DESC LIMIT 1) latest ON true
                WHERE a.is_active AND a.creator_id IS NOT DISTINCT FROM $3::bigint ORDER BY array_position($1::text[], a.platform), a.handle`,
                [PLATFORMS, now(), await chosenCreator(query, req.query.creator)]);
            res.json({ status: 'Success', data: { accounts: rows.rows, nextRunAt: nextDailyRun(now()) } });
        } catch (error) {
            console.error('Collection status failed:', error);
            res.status(500).json({ status: 'Error', message: 'อ่านสถานะการเก็บข้อมูลไม่สำเร็จ' });
        }
    });

    /**
     * Every active account of the chosen creator side by side for the last `days` Bangkok dates (7, 30 or 90): its follower history,
     * the change from the day before the window, and the posts published inside the window with their latest counters.
     * A platform with a retention limit only reports what it may keep; `windowStart` says where its data begins.
     */
    router.get('/overview', async (req, res) => {
        const today = reportingDate(now());
        // Either the last `days` (7, 30 or 90) or a range `from`–`to` of Bangkok dates, both included, up to today.
        let from: string, to: string;
        if (req.query.from !== undefined || req.query.to !== undefined) {
            const start = isoDate(req.query.from), end = isoDate(req.query.to);
            if (!start || !end || start > end || end > today || daysBetween(start, end) > OVERVIEW_MAX_DAYS) {
                res.status(400).json({ status: 'Error', message: `ช่วงวันที่ต้องเป็น YYYY-MM-DD วันเริ่มไม่เกินวันสิ้นสุด ไม่เกินวันนี้ และยาวไม่เกิน ${OVERVIEW_MAX_DAYS} วัน` });
                return;
            }
            from = start; to = end;
        } else {
            const count = Number(req.query.days ?? 30);
            if (!OVERVIEW_DAYS.includes(count)) { res.status(400).json({ status: 'Error', message: 'ช่วงเวลาต้องเป็น 7, 30 หรือ 90 วัน' }); return; }
            from = shiftDate(today, -(count - 1)); to = today;
        }
        const days = daysBetween(from, to);
        try {
            const accounts = await query<{ id: number; platform: Platform }>(`SELECT id, platform, handle, display_name,
                    COALESCE(stored_avatar_url, avatar_url) AS avatar_url, is_verified
                FROM social.accounts WHERE is_active AND creator_id IS NOT DISTINCT FROM $2::bigint
                ORDER BY array_position($1::text[], platform), handle`, [PLATFORMS, await chosenCreator(query, req.query.creator)]);
            const data = [];
            for (const account of accounts.rows) {
                const retention = RETENTION_DAYS[account.platform];
                const since = retention ? new Date(now().getTime() - retention * 86400000) : null;
                // The window never reaches past retention; the follower baseline is the day before it starts.
                // A window wholly older than retention is empty: its start falls after its end and every query finds nothing.
                const kept = retention ? shiftDate(today, -(retention - 1)) : null;
                const windowStart = kept && kept > from ? kept : from;
                const shares = COUNTS_SHARES[account.platform];
                // The period of the same length just before; left out where retention does not reach that far back.
                const length = Math.max(daysBetween(windowStart, to), 0);
                const previousStart = length === 0 || (kept && shiftDate(windowStart, -length) < kept) ? null : shiftDate(windowStart, -length);
                const history = await query<FollowerRow>(`SELECT date::text AS date, fetched_at, followers, likes, views, posts_count
                    FROM social.account_snapshots WHERE account_id=$1 AND date >= $2::date - 1 AND ($3::timestamptz IS NULL OR fetched_at > $3)
                    ORDER BY date`, [account.id, previousStart ?? windowStart, since]);
                // Posts published from $3 to $5 (Bangkok dates, inclusive) with their latest counters inside retention.
                const posts = `SELECT p.platform_post_id AS post_id, p.format, p.caption, p.url, COALESCE(p.stored_cover_url, p.thumbnail_url) AS thumbnail_url,
                        p.published_at, (p.published_at AT TIME ZONE 'Asia/Bangkok')::date AS published_date,
                        s.views, s.likes, s.comments, s.shares, s.saves
                    FROM social.posts p
                    LEFT JOIN LATERAL (SELECT * FROM social.post_snapshots WHERE post_id=p.id AND ($2::timestamptz IS NULL OR fetched_at > $2)
                        ORDER BY date DESC LIMIT 1) s ON true
                    WHERE p.account_id=$1 AND p.published_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Bangkok')
                        AND p.published_at < (($5::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')
                        AND ($2::timestamptz IS NULL OR p.last_seen_at > $2)`;
                const rate = rateable('s', '$4::boolean');
                const sums = `COUNT(*)::int AS published, COUNT(s.views)::int AS measured,
                        SUM(s.views)::text AS views, SUM(s.likes)::text AS likes, SUM(s.comments)::text AS comments,
                        SUM(s.shares)::text AS shares, SUM(s.saves)::text AS saves,
                        ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY s.views))::bigint::text AS median_views,
                        COUNT(*) FILTER (WHERE ${rate})::int AS rated,
                        SUM(${interactions('s', '$4::boolean')}) FILTER (WHERE ${rate})::text AS rated_interactions,
                        SUM(s.views) FILTER (WHERE ${rate})::text AS rated_views,
                        ROUND(SUM(${interactions('s', '$4::boolean')}) FILTER (WHERE ${rate}) * 100.0
                            / NULLIF(SUM(s.views) FILTER (WHERE ${rate}), 0), 2)::text AS engagement_rate`;
                const current = [account.id, since, windowStart, shares, to];
                const totals = await query(`SELECT ${sums} FROM (${posts}) s`, current);
                const daily = await query(`SELECT s.published_date::text AS date, ${sums} FROM (${posts}) s
                    GROUP BY s.published_date ORDER BY s.published_date`, current);
                const previous = previousStart === null ? null : (await query(`SELECT ${sums} FROM (${posts}) s`,
                    [account.id, since, previousStart, shares, shiftDate(windowStart, -1)])).rows[0];
                const gains = await viewGains(account.id, since, windowStart, to);
                const gainers = await topGainers(account.id, since, windowStart, to);
                const previousGains = previousStart === null ? null : await viewGains(account.id, since, previousStart, shiftDate(windowStart, -1));
                const top = await query(`SELECT s.*, ${postRate('s', '$4::boolean')} AS engagement_rate FROM (${posts}) s
                    WHERE s.views IS NOT NULL ORDER BY s.views DESC, s.published_at DESC LIMIT ${TOP_POSTS}`, current);
                const rows = history.rows, latest = rows.at(-1) ?? null;
                const followers = followerChange(rows, windowStart, to);
                const previousFollowers = previousStart === null ? null : followerChange(rows, previousStart, shiftDate(windowStart, -1));
                data.push({
                    account, latest, windowStart, retentionDays: retention ?? null, countsShares: shares,
                    followersChange: followers?.change ?? null, followersBaselineDate: followers?.from ?? null,
                    previousFollowersChange: previousFollowers?.change ?? null,
                    history: rows.filter(row => row.date >= windowStart && row.date <= to),
                    viewGains: gains, previousViewGains: previousGains?.views ?? null, topGainers: gainers,
                    posts: totals.rows[0], previous, daily: daily.rows, topPosts: top.rows.map(({ published_date: _, ...post }) => post),
                });
            }
            res.json({ status: 'Success', data: { days, today, from, to, accounts: data } });
        } catch { failed(res); }
    });

    /** Rows a platform's terms still allow to be shown; %s is the column that dates the row and $1 is now. */
    const kept = `(social.retention_days(a.platform) IS NULL OR %s > $1::timestamptz - make_interval(days => social.retention_days(a.platform)))`;
    /** The posts of one creator's active accounts between two Bangkok dates (inclusive) with their latest counters. */
    const postsBetween = (creator: string | null, from: string, to: string) => query<CalendarPost>(`SELECT a.id AS account_id, a.platform, a.handle, p.platform_post_id AS post_id, p.format, p.caption, p.url,
            COALESCE(p.stored_cover_url, p.thumbnail_url) AS cover_url, p.stored_cover_url IS NOT NULL AS cover_stored,
            p.duration_sec, p.published_at, s.views, s.likes, s.comments, s.shares, s.saves, s.fetched_at AS measured_at,
            ${postRate('s', "(a.platform = ANY($4::text[]))")} AS engagement_rate
        FROM social.accounts a JOIN social.posts p ON p.account_id = a.id
        LEFT JOIN LATERAL (SELECT * FROM social.post_snapshots ps WHERE ps.post_id = p.id AND ${kept.replace('%s', 'ps.fetched_at')}
            ORDER BY ps.date DESC LIMIT 1) s ON true
        WHERE a.is_active AND a.creator_id IS NOT DISTINCT FROM $5::bigint AND ${kept.replace('%s', 'p.last_seen_at')}
            AND p.published_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
            AND p.published_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')
        ORDER BY p.published_at, p.id`,
        [now(), from, to, PLATFORMS.filter(platform => COUNTS_SHARES[platform]), creator]);

    /**
     * The publishing calendar: every clip of a Bangkok month with its post on each platform, the dates of the month before
     * for comparison, and the date and views of every clip of the year. A clip posted to several platforms is one entry, dated by its first post. Counters are lifetime totals.
     */
    router.get('/calendar', async (req, res) => {
        const today = reportingDate(now());
        const year = Number(req.query.year ?? today.slice(0, 4)), month = Number(req.query.month ?? today.slice(5, 7));
        if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
            res.status(400).json({ status: 'Error', message: 'ปีหรือเดือนไม่ถูกต้อง' });
            return;
        }
        const prefix = `${year}-${String(month).padStart(2, '0')}`;
        const previousPrefix = shiftDate(`${prefix}-01`, -1).slice(0, 7);
        // Far enough back for the normal level of the month's first posts, and at least the whole year.
        const typicalFrom = shiftDate(`${prefix}-01`, -(TYPICAL_DAYS + 1)), start = typicalFrom < `${year}-01-01` ? typicalFrom : `${year}-01-01`;
        const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
        try {
            const creator = await chosenCreator(query, req.query.creator);
            const accounts = await query(`SELECT a.id, a.platform, a.handle,
                    (SELECT min((p.published_at AT TIME ZONE 'Asia/Bangkok')::date)::text FROM social.posts p
                        WHERE p.account_id = a.id AND ${kept.replace('%s', 'p.last_seen_at')}) AS first_post_date
                FROM social.accounts a WHERE a.is_active AND a.creator_id IS NOT DISTINCT FROM $3::bigint
                ORDER BY array_position($2::text[], a.platform), a.handle`, [now(), PLATFORMS, creator]);
            // One day either side of the year, so a clip cross-posted around New Year is still matched and dated correctly.
            const posts = await postsBetween(creator, shiftDate(start, -1), `${year + 1}-01-01`);
            const clips = groupClips(posts.rows).map(group => ({ date: reportingDate(group[0].published_at), group }));
            const during = (period: string) => clips.filter(clip => clip.date.startsWith(period));
            // Net followers of a day need a snapshot on it and on the day before; other days are left out, not guessed.
            const followers = await query(`SELECT a.platform, s.account_id, s.date::text AS date, (s.followers - before.followers)::text AS change
                FROM social.account_snapshots s JOIN social.accounts a ON a.id = s.account_id
                JOIN social.account_snapshots before ON before.account_id = s.account_id AND before.date = s.date - 1
                WHERE a.is_active AND a.creator_id IS NOT DISTINCT FROM $4::bigint AND s.date BETWEEN $2::date AND $3::date AND s.followers IS NOT NULL AND before.followers IS NOT NULL
                    AND ${kept.replace('%s', 'before.fetched_at')}
                ORDER BY s.date, a.id`, [now(), `${prefix}-01`, lastDay, creator]);
            res.json({ status: 'Success', data: {
                year, month, today, accounts: accounts.rows,
                clips: during(prefix).map(clip => describeClip(clip.group, PLATFORMS, posts.rows)),
                previousClips: during(previousPrefix).map(clip => ({ date: clip.date, views: platformViews(clip.group) })),
                yearClips: during(`${year}-`).map(clip => ({ date: clip.date, views: platformViews(clip.group) })),
                followers: followers.rows,
            } });
        } catch (error) {
            console.error('Calendar failed:', error);
            failed(res);
        }
    });

    /** What a list needs to show a clip on the chosen platforms. */
    const brief = (id: string, posts: CalendarPost[]) => ({
        id, published_at: posts[0].published_at, caption: posts.find(post => post.caption)?.caption ?? null, views: totalViews(posts), covers: clipCovers(posts),
        links: posts.map(post => ({ platform: post.platform, url: postLink(post) })),
    });

    /** The platforms of ?platforms=tiktok,youtube, every platform without it, or NULL when one is unknown. */
    const askedPlatforms = (req: Request): Platform[] | null => {
        if (req.query.platforms === undefined) return [...PLATFORMS];
        const asked = String(req.query.platforms).split(',');
        return asked.every(platform => PLATFORMS.includes(platform as Platform)) ? PLATFORMS.filter(platform => asked.includes(platform)) : null;
    };

    const activePlatforms = (creator: string | null) => query<{ platform: Platform }>(
        'SELECT DISTINCT platform FROM social.accounts WHERE is_active AND creator_id IS NOT DISTINCT FROM $1::bigint', [creator]);

    const libraries = new Map<string | null, { at: number; loaded: Promise<{ available: Platform[]; clips: LibraryClip[] }> }>();
    const loadLibrary = (creator: string | null) => {
        const at = now().getTime(), library = libraries.get(creator);
        if (library && at - library.at < LIBRARY_TTL) return library.loaded;
        const today = reportingDate(now());
        const loaded = Promise.all([
            activePlatforms(creator), postsBetween(creator, '2000-01-01', today),
        ]).then(([accounts, posts]) => ({
            available: PLATFORMS.filter(platform => accounts.rows.some(row => row.platform === platform)),
            clips: buildLibrary(posts.rows, Date.parse(`${shiftDate(today, 1 - SETTLED_DAYS)}T00:00:00+07:00`) - 1),
        }));
        const loading = { at, loaded };
        libraries.set(creator, loading);
        loaded.catch(() => { if (libraries.get(creator) === loading) libraries.delete(creator); });
        return loaded;
    };

    /**
     * Every clip, one entry for all the platforms it is on, a page at a time. ?platforms= limits whose counters count, ?search=
     * takes words that must all be in a caption, ?from= and ?to= are Bangkok dates (inclusive), ?sort= is views, latest or ratio
     * (views as a multiple of the usual for clips published around the same time).
     */
    router.get('/clips', async (req, res) => {
        const platforms = askedPlatforms(req), sort = String(req.query.sort ?? 'views') as LibrarySort, page = Number(req.query.page ?? 1);
        const from = req.query.from === undefined ? null : isoDate(req.query.from), to = req.query.to === undefined ? null : isoDate(req.query.to);
        const search = String(req.query.search ?? '');
        if (!platforms || !LIBRARY_SORTS.includes(sort) || !Number.isInteger(page) || page < 1 || page > 9999 || search.length > 200
            || (req.query.from !== undefined && !from) || (req.query.to !== undefined && !to) || (from && to && from > to)) {
            res.status(400).json({ status: 'Error', message: 'ตัวกรองไม่ถูกต้อง' });
            return;
        }
        try {
            const { available, clips } = await loadLibrary(await chosenCreator(query, req.query.creator));
            const found = searchLibrary(clips, {
                platforms, sort, words: searchKey(search).split(/\s+/).filter(Boolean),
                from: from ? Date.parse(`${from}T00:00:00+07:00`) : -Infinity, before: to ? Date.parse(`${shiftDate(to, 1)}T00:00:00+07:00`) : Infinity,
            });
            res.json({ status: 'Success', data: {
                available, platforms: available.filter(platform => platforms.includes(platform)),
                years: [...new Set(clips.map(clip => Number(reportingDate(clip.posts[0].published_at).slice(0, 4))))].sort((a, b) => b - a),
                total: found.length, page, pages: Math.ceil(found.length / LIBRARY_PAGE),
                clips: found.slice((page - 1) * LIBRARY_PAGE, page * LIBRARY_PAGE).map(item => describeFound(item, PLATFORMS)),
            } });
        } catch (error) {
            console.error('Clip library failed:', error);
            failed(res);
        }
    });

    /** One clip on every platform it is on, with its counters and the views it gained each day. The id names any of its posts: platform-postid. */
    router.get('/clips/:id', async (req, res) => {
        try {
            const id = String(req.params.id);
            // A link to a clip works whichever channel is chosen, so the clip itself says whose library to read.
            const owner = (await query<{ creator_id: string | null }>(`SELECT a.creator_id::text AS creator_id FROM social.posts p JOIN social.accounts a ON a.id = p.account_id
                WHERE a.is_active AND a.platform = split_part($1, '-', 1) AND p.platform_post_id = substr($1, strpos($1, '-') + 1)
                ORDER BY a.creator_id NULLS LAST LIMIT 1`, [id])).rows[0];
            const clip = owner && (await loadLibrary(owner.creator_id)).clips.find(item => item.posts.some(post => `${post.platform}-${post.post_id}` === id));
            if (!clip) { res.status(404).json({ status: 'Error', message: 'ไม่พบคลิปนี้' }); return; }
            const readings = await query<{ account_id: string; post_id: string; at: Date; views: number }>(`SELECT p.account_id, p.platform_post_id AS post_id, s.fetched_at AS at, s.views::float8 AS views
                FROM unnest($2::text[], $3::text[]) AS wanted(account_id, post_id)
                JOIN social.posts p ON p.platform_post_id = wanted.post_id AND p.account_id::text = wanted.account_id
                JOIN social.accounts a ON a.id = p.account_id JOIN social.post_snapshots s ON s.post_id = p.id
                WHERE s.views IS NOT NULL AND ${kept.replace('%s', 's.fetched_at')} ORDER BY s.fetched_at`,
                [now(), clip.posts.map(post => String(post.account_id)), clip.posts.map(post => post.post_id)]);
            const curves = clip.posts.map((post): Reading[] => readings.rows.filter(row => String(row.account_id) === String(post.account_id) && row.post_id === post.post_id));
            res.json({ status: 'Success', data: {
                id: clip.id, published_at: clip.posts[0].published_at, caption: clip.posts.find(post => post.caption)?.caption ?? null,
                duration_sec: clip.posts.find(post => post.duration_sec !== null)?.duration_sec ?? null, covers: clip.covers, views: totalViews(clip.posts),
                posts: clip.posts.map((post, index) => ({
                    platform: post.platform, url: postLink(post), published_at: post.published_at, measured_at: post.measured_at,
                    views: post.views, likes: post.likes, comments: post.comments, shares: post.shares, saves: post.saves, engagement_rate: post.engagement_rate,
                    ratio: clip.ratios[index] === null ? null : Math.round(clip.ratios[index]! * 10) / 10,
                    readings: curves[index].length, ...dailyGains(post.published_at, curves[index]),
                })).sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform)),
            } });
        } catch (error) {
            console.error('Clip detail failed:', error);
            failed(res);
        }
    });

    /**
     * Which kinds of clips do better than usual: a year of settled clips grouped by length, series (hashtag), weekday and
     * hour, clips that did well on one platform only, and how the clips of the last two weeks are doing for their age. ?platforms=tiktok,youtube limits which platforms' views count; the default is every platform.
     */
    router.get('/insights', async (req, res) => {
        const asked = askedPlatforms(req);
        if (!asked) {
            res.status(400).json({ status: 'Error', message: 'แพลตฟอร์มไม่ถูกต้อง' });
            return;
        }
        const today = reportingDate(now()), to = shiftDate(today, -SETTLED_DAYS), from = shiftDate(to, -(INSIGHT_DAYS - 1));
        try {
            const creator = await chosenCreator(query, req.query.creator);
            const [accounts, posts, snapshots] = await Promise.all([
                activePlatforms(creator),
                postsBetween(creator, shiftDate(from, -NEIGHBOUR_DAYS), today),
                // Every daily reading of the clips recent enough to set the usual level at each age.
                query<{ account_id: string; post_id: string; hours: number; views: number }>(`SELECT p.account_id, p.platform_post_id AS post_id,
                        (extract(epoch FROM s.fetched_at - p.published_at) / 3600)::float8 AS hours, s.views::float8 AS views
                    FROM social.accounts a JOIN social.posts p ON p.account_id = a.id JOIN social.post_snapshots s ON s.post_id = p.id
                    WHERE a.is_active AND a.creator_id IS NOT DISTINCT FROM $3::bigint AND s.views IS NOT NULL AND s.fetched_at > p.published_at AND ${kept.replace('%s', 's.fetched_at')}
                        AND p.published_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok') AND p.published_at <= $1::timestamptz
                    ORDER BY s.fetched_at`, [now(), shiftDate(today, -REFERENCE_DAYS), creator]),
            ]);
            const platforms = asked;
            const start = Date.parse(`${from}T00:00:00+07:00`), end = Date.parse(`${shiftDate(to, 1)}T00:00:00+07:00`) - 1;
            const everyClip = groupClips(posts.rows), rated = rateClips(everyClip, posts.rows, platforms, start, end);
            const { groups, takeaways, listed } = buildInsights(rated);
            const { lopsided, ...shares } = spread(rated);
            const curves = new Map<string, Map<string, Curve>>(); // account, then post
            for (const { account_id, post_id, hours, views } of snapshots.rows) {
                const account = curves.get(String(account_id)) ?? new Map<string, Curve>();
                curves.set(String(account_id), account.set(post_id, [...account.get(post_id) ?? [], { hours, views }]));
            }
            const recentFrom = now().getTime() - RECENT_DAYS * 86_400_000;
            const recent = everyClip.filter(group => group[0].published_at.getTime() >= recentFrom).flatMap(group => {
                const chosen = group.filter(post => platforms.includes(post.platform));
                return chosen.length ? [{
                    ...brief(`${group[0].platform}-${group[0].post_id}`, chosen),
                    posts: chosen.map(post => {
                        const account = curves.get(String(post.account_id)), latest = account?.get(post.post_id)?.at(-1);
                        const found = latest ? progress(latest, [...account!].filter(([id]) => id !== post.post_id).map(([, curve]) => curve)) : null;
                        const whole = (value: number) => Math.round(value);
                        return {
                            platform: post.platform, views: post.views, hours: latest ? Math.round(latest.hours) : null,
                            ratio: found?.ratio == null ? null : Math.round(found.ratio * 10) / 10,
                            forecast: found?.forecast ? { low: whole(found.forecast.low), middle: whole(found.forecast.middle), high: whole(found.forecast.high) } : null,
                            comparable: (found?.references ?? 0) >= REFERENCE_MIN,
                        };
                    }),
                }] : [];
            }).reverse();
            const available = PLATFORMS.filter(platform => accounts.rows.some(row => row.platform === platform));
            res.json({ status: 'Success', data: {
                platforms: available.filter(platform => platforms.includes(platform)), recent, spread: { ...shares, clips: lopsided.map(clip => ({ ...brief(clip.id, clip.posts), ratios: Object.fromEntries(Object.entries(clip.ratios).map(([platform, value]) => [platform, Math.round(value * 10) / 10])) })) },
                from, to, clips: rated.length, available, groups, takeaways,
                listed: listed.map(clip => ({ ...brief(clip.id, clip.posts), ratio: Math.round(clip.ratio * 10) / 10 })),
            } });
        } catch (error) {
            console.error('Insights failed:', error);
            failed(res);
        }
    });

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
                    s.date::text AS record_date, s.fetched_at, s.views, s.likes, s.comments, s.shares, s.saves,
                    ${postRate('s', '$5::boolean')} AS engagement_rate
                FROM social.posts p
                LEFT JOIN LATERAL (SELECT * FROM social.post_snapshots WHERE post_id=p.id AND ($2::timestamptz IS NULL OR fetched_at > $2)
                    ORDER BY date DESC LIMIT 1) s ON true
                WHERE ${filter}
                ORDER BY ${sort} ${order} NULLS LAST, p.id DESC LIMIT $3 OFFSET $4`,
                [account.rows[0].id, t.since, PAGE_SIZE, (page - 1) * PAGE_SIZE, COUNTS_SHARES[t.platform]]);
            res.json({ status: 'Success', data: rows.rows,
                pagination: { total: total.rows[0].count, page, limit: PAGE_SIZE, totalPages: Math.ceil(total.rows[0].count / PAGE_SIZE) } });
        } catch { failed(res); }
    });

    return router;
}
