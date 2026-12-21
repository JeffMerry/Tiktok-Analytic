import type { DatabaseQuery } from '../config/db';
import { reportingDate } from './reporting';

export const shiftDate = (date: string, days: number) => {
    const value = new Date(`${date}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
};
interface Counters { views: number | null; likes: number | null; comments: number | null; shares: number | null; fetched_at?: string; }
interface ChannelDay { record_date: string; followers: number; total_likes: number; video_count: number; }
export interface OverviewVideo {
    id: number; video_id: string; caption: string | null; cover_url: string | null; duration: number | null;
    posted_date: string | null; posted_at: string | null;
    latest: Counters | null; snapshots: Record<string, Counters> | null;
}
const count = (value: unknown): number | null => value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
const change = (current: number | null, previous: number | null) => ({
    current, previous,
    difference: current === null || previous === null ? null : current - previous,
    percent: current === null || previous === null || previous <= 0 ? null : Number(((current - previous) / previous * 100).toFixed(2)),
});

export function buildOverview(history: ChannelDay[], videos: OverviewVideo[], days: number, today: string) {
    const dayMap = new Map(history.map(row => [row.record_date, row]));
    const period = (start: string, end: string) => {
        const baseline = shiftDate(start, -1);
        const first = dayMap.get(baseline), last = dayMap.get(end);
        const eligible = videos.filter(v => v.posted_date === null || v.posted_date <= end);
        const old = eligible.filter(v => v.posted_date !== null && v.posted_date < start);
        const complete = !!first && !!last && eligible.length === Number(last.video_count)
            && old.length === Number(first.video_count) && eligible.every(v => v.posted_date !== null && v.snapshots?.[end]
                && (v.posted_date >= start || v.snapshots?.[baseline]));
        const delta = (key: keyof Omit<Counters, 'fetched_at'>) => {
            if (!complete) return null;
            let total = 0;
            for (const video of eligible) {
                const after = count(video.snapshots?.[end]?.[key]);
                const before = video.posted_date! >= start ? 0 : count(video.snapshots?.[baseline]?.[key]);
                // Missing measurements or counter corrections must not look like new engagement.
                if (after === null || before === null || after < before) return null;
                total += after - before;
            }
            return total;
        };
        const views = delta('views'), likes = delta('likes'), comments = delta('comments'), shares = delta('shares');
        const engagement = views !== null && views > 0 && likes !== null && comments !== null && shares !== null
            ? Number(((likes + comments + shares) / views * 100).toFixed(2)) : null;
        return {
            start, end, baseline,
            observedDays: history.filter(row => row.record_date >= start && row.record_date <= end).length,
            boundaryDaysAvailable: !!first && !!last,
            videoSnapshotsComplete: complete,
            followers: first && last ? Number(last.followers) - Number(first.followers) : null,
            channelLikes: first && last ? Number(last.total_likes) - Number(first.total_likes) : null,
            views, likes, comments, shares, engagement,
            published: videos.filter(v => v.posted_date && v.posted_date >= start && v.posted_date <= end).length,
        };
    };
    const current = period(shiftDate(today, -days), shiftDate(today, -1));
    const previous = period(shiftDate(today, -days * 2), shiftDate(today, -days - 1));
    const cohort = videos.filter(v => v.posted_date && v.posted_date >= current.start && v.posted_date <= current.end);
    const measured = cohort.filter(v => v.latest && ['views', 'likes', 'comments', 'shares'].every(k => count(v.latest?.[k as keyof Counters]) !== null));
    const sum = (key: keyof Omit<Counters, 'fetched_at'>) => measured.reduce((total, v) => total + Number(v.latest![key]), 0);
    const sortedViews = measured.map(v => Number(v.latest!.views)).sort((a, b) => a - b);
    const median = sortedViews.length ? (sortedViews[Math.floor((sortedViews.length - 1) / 2)] + sortedViews[Math.floor(sortedViews.length / 2)]) / 2 : null;
    const totalViews = sum('views');
    const daily = Array.from({ length: days }, (_, index) => {
        const date = shiftDate(current.start, index), before = dayMap.get(shiftDate(date, -1)), after = dayMap.get(date);
        return { date, followersTotal: after ? Number(after.followers) : null,
            followers: before && after ? Number(after.followers) - Number(before.followers) : null,
            likes: before && after ? Number(after.total_likes) - Number(before.total_likes) : null,
            published: videos.filter(v => v.posted_date === date).length };
    });
    return {
        days, timeZone: 'Asia/Bangkok', excludesToday: true,
        period: current, previous,
        comparison: { followers: change(current.followers, previous.followers), views: change(current.views, previous.views),
            published: change(current.videoSnapshotsComplete ? current.published : null, previous.videoSnapshotsComplete ? previous.published : null), engagement: change(current.engagement, previous.engagement) },
        daily,
        cohort: { tracked: cohort.length, measured: measured.length, totalViews: measured.length ? totalViews : null,
            totalLikes: measured.length ? sum('likes') : null, totalComments: measured.length ? sum('comments') : null,
            totalShares: measured.length ? sum('shares') : null,
            medianViews: median, avgViews: measured.length ? Math.round(totalViews / measured.length) : null,
            engagement: totalViews > 0 ? Number(((sum('likes') + sum('comments') + sum('shares')) / totalViews * 100).toFixed(2)) : null },
        topVideos: [...measured].sort((a, b) => Number(b.latest!.views) - Number(a.latest!.views)).slice(0, 5),
        topGainers: videos.flatMap(video => {
            if (!video.posted_date || video.posted_date > current.end) return [];
            const end = video.snapshots?.[current.end];
            const baseline = video.posted_date >= current.start ? { views: 0 } : video.snapshots?.[current.baseline];
            const after = count(end?.views), before = count(baseline?.views);
            if (after === null || before === null || after < before) return [];
            return [{ ...video, viewIncrease: after - before }];
        }).sort((a, b) => b.viewIncrease - a.viewIncrease).slice(0, 5),
    };
}

export async function getOverview(username: string, days: number, query: DatabaseQuery, now = new Date()) {
    const today = reportingDate(now);
    const profileResult = await query(`SELECT c.id, c.handle AS username, c.display_name, COALESCE(c.stored_avatar_url, c.avatar_url) AS avatar_url, c.is_verified,
        d.followers, d.likes AS total_likes, d.posts_count AS video_count, d.date::text AS record_date, d.fetched_at
        FROM social.accounts c LEFT JOIN LATERAL (SELECT * FROM social.account_snapshots WHERE account_id=c.id
        ORDER BY date DESC LIMIT 1) d ON true WHERE c.platform='tiktok' AND c.handle=$1`, [username]);
    const profile = profileResult.rows[0];
    if (!profile) return null;
    const dates = [shiftDate(today, -days * 2 - 1), shiftDate(today, -days - 1), shiftDate(today, -1)];
    const historyResult = await query<ChannelDay>(`SELECT date::text AS record_date, followers, likes AS total_likes, posts_count AS video_count
        FROM social.account_snapshots WHERE account_id=$1 AND date BETWEEN $2::date AND $3::date ORDER BY date`, [profile.id, dates[0], dates[2]]);
    // Snapshots taken before a post was published are ignored.
    const videosResult = await query(`SELECT v.id,v.platform_post_id AS video_id,v.caption,COALESCE(v.stored_cover_url, v.thumbnail_url) AS cover_url,v.duration_sec AS duration,
        v.published_at AS posted_at, (v.published_at AT TIME ZONE 'Asia/Bangkok')::date::text AS posted_date,
        row_to_json(latest) AS latest, snapshots.values AS snapshots
        FROM social.posts v
        LEFT JOIN LATERAL (SELECT views,likes,comments,shares,fetched_at FROM social.post_snapshots
            WHERE post_id=v.id AND (v.published_at IS NULL OR fetched_at >= v.published_at)
            ORDER BY fetched_at DESC LIMIT 1) latest ON true
        LEFT JOIN LATERAL (SELECT jsonb_object_agg(s.date::text,jsonb_build_object('views',s.views,'likes',s.likes,'comments',s.comments,'shares',s.shares))
            FILTER (WHERE s.post_id IS NOT NULL) AS values
            FROM unnest($2::date[]) AS d(day)
            LEFT JOIN social.post_snapshots s ON s.post_id=v.id AND s.date=d.day AND s.fetched_at >= v.published_at
        ) snapshots ON true WHERE v.account_id=$1`, [profile.id, dates]);
    const videos = videosResult.rows as OverviewVideo[];
    const overview = buildOverview(historyResult.rows, videos, days, today);
    return {
        generatedAt: now.toISOString(),
        profile: { username: profile.username, displayName: profile.display_name, avatarUrl: profile.avatar_url, isVerified: profile.is_verified,
            followers: count(profile.followers), likes: count(profile.total_likes), videoCount: count(profile.video_count),
            recordedDate: profile.record_date, updatedAt: profile.fetched_at },
        quality: { trackedVideos: videos.length, reportedVideos: count(profile.video_count),
            measuredVideos: videos.filter(v => count(v.latest?.views) !== null).length,
            oldestVideoUpdate: videos.map(v => v.latest?.fetched_at).filter((x): x is string => !!x).map(x => new Date(x).toISOString()).sort()[0] ?? null },
        ...overview,
    };
}

