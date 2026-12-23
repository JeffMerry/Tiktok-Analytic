import type { Platform } from './syncTypes';
import { platformViews, type CalendarPost } from './calendarModel';

/** What kinds of clips do better than the account's usual, over a year of settled clips. */
export const INSIGHT_DAYS = 365;
/** A clip younger than this is still collecting most of its views, so it is neither judged nor used as a yardstick. */
export const SETTLED_DAYS = 7;
/** Usual views are read from the account's other posts this many days either side, so channel growth does not favour new clips. */
export const NEIGHBOUR_DAYS = 60;
const NEIGHBOUR_MIN = 10;
/** Fewer clips than this say nothing about their group. */
export const GROUP_MIN = 10;
/** A tag on more of the clips than this names the channel, not a series. */
const CHANNEL_TAG_SHARE = 0.6;
/** Tags that mostly sit on the same clips are one series. */
const SAME_SERIES = 0.7;
/** Strict, because many groups are compared at once and some would stand out by chance. */
const STRONG_Z = 3.3, SOME_Z = 2.5, MIN_EFFECT = 1.2;
const TOP_CLIPS = 5;

const DAY = 86_400_000;
const time = (post: CalendarPost) => post.published_at.getTime();
export function median(values: number[]): number | null {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

/** A post's views as a multiple of the median of its account's settled posts published around the same time. */
export function neighbourRatio(post: CalendarPost, posts: CalendarPost[], settledBefore: number): number | null {
    if (post.views === null || time(post) > settledBefore) return null;
    const near = posts.filter(other => other !== post && other.account_id === post.account_id && other.views !== null
        && time(other) <= settledBefore && Math.abs(time(other) - time(post)) <= NEIGHBOUR_DAYS * DAY).map(other => Number(other.views));
    const usual = near.length >= NEIGHBOUR_MIN ? median(near)! : 0;
    return usual > 0 ? Number(post.views) / usual : null;
}

export interface RatedClip { id: string; posts: CalendarPost[]; ratio: number; ratios: Partial<Record<Platform, number>>; published: Date; duration: number | null; tags: string[] }

/** A clip on several platforms counts once, at the median of its multiples, so no platform's scale outweighs another's. */
export function rateClips(groups: CalendarPost[][], all: CalendarPost[], platforms: readonly Platform[], from: number, settledBefore: number): RatedClip[] {
    return groups.flatMap(group => {
        const published = group[0].published_at;
        if (published.getTime() < from || published.getTime() > settledBefore) return [];
        const posts = group.filter(post => platforms.includes(post.platform));
        const ratios: Partial<Record<Platform, number>> = {}, known: number[] = [];
        for (const post of posts) {
            const value = neighbourRatio(post, all, settledBefore);
            if (value === null) continue;
            known.push(value);
            ratios[post.platform] = Math.max(ratios[post.platform] ?? 0, value);
        }
        const ratio = median(known);
        if (ratio === null) return [];
        return [{
            id: `${group[0].platform}-${group[0].post_id}`, posts, ratio, ratios, published,
            // Read from every platform of the clip: Facebook reports no length, and tags differ between captions.
            duration: group.find(post => post.duration_sec !== null)?.duration_sec ?? null,
            tags: [...new Set(group.flatMap(post => (post.caption ?? '').normalize('NFC').toLowerCase().match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? []))],
        }];
    });
}

/** How far a group's multiples sit above (+) or below (-) the rest's: the Mann-Whitney z, which one viral clip cannot sway. */
export function rankZ(group: number[], rest: number[]): number {
    const n = group.length, m = rest.length;
    if (!n || !m) return 0;
    let wins = 0;
    for (const a of group) for (const b of rest) wins += a > b ? 1 : a === b ? 0.5 : 0;
    return (wins - n * m / 2) / Math.sqrt(n * m * (n + m + 1) / 12);
}

export type Signal = 'strong' | 'some' | null;
export interface InsightGroup {
    key: string; also: string[]; clips: number; ratio: number | null; rest: number | null;
    /** Share of the group's clips that reached at least twice the usual views, in per cent. */
    doubled: number | null; enough: boolean; signal: Signal; z: number; top: string[];
}
const round = (value: number | null) => value === null ? null : Math.round(value * 100) / 100;

function describe(key: string, clips: RatedClip[], all: RatedClip[], also: string[] = []): InsightGroup {
    const inside = new Set(clips), ratios = clips.map(clip => clip.ratio), others = all.filter(clip => !inside.has(clip)).map(clip => clip.ratio);
    const enough = clips.length >= GROUP_MIN, ratio = median(ratios), rest = median(others);
    const z = enough && others.length >= GROUP_MIN ? rankZ(ratios, others) : 0;
    const effect = ratio && rest ? Math.max(ratio / rest, rest / ratio) : 1;
    // The medians must lean the same way as the ranks, or the sentence built from them would contradict itself.
    const agrees = ratio !== null && rest !== null && (z > 0) === (ratio > rest);
    const signal: Signal = !agrees || effect < MIN_EFFECT ? null : Math.abs(z) >= STRONG_Z ? 'strong' : Math.abs(z) >= SOME_Z ? 'some' : null;
    return {
        key, also, clips: clips.length, ratio: round(ratio), rest: round(rest), enough, signal, z: round(z)!,
        doubled: clips.length ? Math.round(ratios.filter(value => value >= 2).length / clips.length * 100) : null,
        top: [...clips].sort((a, b) => b.ratio - a.ratio).slice(0, TOP_CLIPS).map(clip => clip.id),
    };
}

const bangkok = (date: Date) => new Date(date.getTime() + 7 * 3_600_000);
export const LENGTHS: [key: string, under: number][] = [['under-60', 60], ['60-89', 90], ['90-119', 120], ['120-179', 180], ['180-up', Infinity]];
export const HOURS: [key: string, before: number][] = [['00-12', 12], ['12-15', 15], ['15-18', 18], ['18-21', 21], ['21-24', 24]];
const bucket = (value: number, buckets: [string, number][]) => buckets.find(([, limit]) => value < limit)![0];

function seriesGroups(clips: RatedClip[]): InsightGroup[] {
    const byTag = new Map<string, RatedClip[]>();
    for (const clip of clips) for (const tag of clip.tags) byTag.set(tag, [...byTag.get(tag) ?? [], clip]);
    const series: { tag: string; clips: RatedClip[]; also: string[] }[] = [];
    const candidates = [...byTag].filter(([, tagged]) => tagged.length >= GROUP_MIN && tagged.length <= clips.length * CHANNEL_TAG_SHARE)
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    for (const [tag, tagged] of candidates) {
        const same = series.find(item => {
            const shared = tagged.filter(clip => item.clips.includes(clip)).length;
            return shared / (tagged.length + item.clips.length - shared) >= SAME_SERIES;
        });
        if (same) same.also.push(tag); else series.push({ tag, clips: tagged, also: [] });
    }
    return series.map(item => describe(item.tag, item.clips, clips, item.also)).sort((a, b) => b.ratio! - a.ratio!);
}

export type Dimension = 'length' | 'series' | 'weekday' | 'hour';
export function buildInsights(clips: RatedClip[]) {
    const split = (keys: string[], keyOf: (clip: RatedClip) => string | null, all = clips) =>
        keys.map(key => describe(key, all.filter(clip => keyOf(clip) === key), all));
    const timed = clips.filter(clip => clip.duration !== null);
    const groups: Record<Dimension, InsightGroup[]> = {
        length: split(LENGTHS.map(([key]) => key), clip => bucket(clip.duration!, LENGTHS), timed),
        series: seriesGroups(clips),
        weekday: split(['1', '2', '3', '4', '5', '6', '0'], clip => String(bangkok(clip.published).getUTCDay())),
        hour: split(HOURS.map(([key]) => key), clip => bucket(bangkok(clip.published).getUTCHours(), HOURS)),
    };
    // The clearest finding of each kind; a series can be named both for doing well and for doing badly.
    const clearest = (dimension: Dimension, direction: 1 | -1) => groups[dimension]
        .filter(group => group.signal !== null && Math.sign(group.z) === direction)
        .sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 1).map(group => ({ dimension, key: group.key, z: group.z }));
    const takeaways = [...clearest('length', 1), ...clearest('series', 1), ...clearest('series', -1), ...clearest('weekday', 1), ...clearest('hour', 1)]
        .sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 3).map(({ dimension, key }) => ({ dimension, key }));
    const listed = new Set(Object.values(groups).flat().flatMap(group => group.top));
    return { groups, takeaways, listed: clips.filter(clip => listed.has(clip.id)) };
}

/** From this multiple a clip did well on a platform. */
const DID_WELL = 2;
const SPREAD_CLIPS = 6;
/** Clips published on several platforms: how many did well everywhere, on some, or on just one, and the most lopsided of the last. */
export function spread(clips: RatedClip[]) {
    const counts = { compared: 0, everywhere: 0, some: 0, alone: 0 };
    const aloneOn: Partial<Record<Platform, number>> = {}, lopsided: { clip: RatedClip; gap: number }[] = [];
    for (const clip of clips) {
        const values = (Object.entries(clip.ratios) as [Platform, number][]).sort((a, b) => b[1] - a[1]);
        if (values.length < 2) continue;
        counts.compared++;
        const well = values.filter(([, value]) => value >= DID_WELL).length;
        if (well === values.length) counts.everywhere++;
        else if (well > 1) counts.some++;
        else if (well === 1) {
            counts.alone++;
            aloneOn[values[0][0]] = (aloneOn[values[0][0]] ?? 0) + 1;
            lopsided.push({ clip, gap: values[0][1] / Math.max(values[1][1], 0.01) });
        }
    }
    return { ...counts, aloneOn, lopsided: lopsided.sort((a, b) => b.gap - a.gap).slice(0, SPREAD_CLIPS).map(item => item.clip) };
}

/** Views across the chosen platforms; NULL when none of them reported any. */
export function totalViews(posts: CalendarPost[]): string | null {
    const known = Object.values(platformViews(posts)).filter(value => value !== null);
    return known.length ? known.reduce((sum, value) => sum + BigInt(value), 0n).toString() : null;
}
