import type { Platform } from './syncTypes';
import { clipCovers, groupClips, postLink, type CalendarPost } from './calendarModel';
import { median, neighbourRatio, totalViews } from './insightsModel';

/** A clip with every platform it was published on; `ratios` runs parallel to `posts`. */
export interface LibraryClip { id: string; posts: CalendarPost[]; ratios: (number | null)[]; covers: string[]; text: string }

export const LIBRARY_SORTS = ['views', 'latest', 'ratio'] as const;
export type LibrarySort = typeof LIBRARY_SORTS[number];

/** Folds case and the two ways Thai keyboards often spell the same sound: เเ for แ, and a split ำ. */
export const searchKey = (text: string) => text.normalize('NFC').toLowerCase().replaceAll('เเ', 'แ').replaceAll('\u0e4d\u0e32', '\u0e33');

export const buildLibrary = (posts: CalendarPost[], settledBefore: number): LibraryClip[] => groupClips(posts).map(group => ({
    id: `${group[0].platform}-${group[0].post_id}`, posts: group,
    ratios: group.map(post => neighbourRatio(post, posts, settledBefore)),
    // From every platform, whichever are chosen: the picture is the same and TikTok's own links expire.
    covers: clipCovers(group), text: searchKey(group.map(post => post.caption ?? '').join('\n')),
}));

const known = (values: (string | number | null)[]) => {
    const found = values.filter(value => value !== null);
    return found.length ? found.reduce<bigint>((sum, value) => sum + BigInt(value), 0n).toString() : null;
};
const tenth = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;

export interface LibraryFilter { platforms: readonly Platform[]; words: string[]; from: number; before: number; sort: LibrarySort }

/** The clips on the chosen platforms that hold every word and were published in the period, best first; unknown values come last. */
export function searchLibrary(clips: LibraryClip[], { platforms, words, from, before, sort }: LibraryFilter) {
    const found = clips.flatMap(clip => {
        const chosen = clip.posts.map((post, index) => ({ post, ratio: clip.ratios[index] })).filter(({ post }) => platforms.includes(post.platform));
        const published = chosen[0]?.post.published_at.getTime();
        if (published === undefined || published < from || published >= before || !words.every(word => clip.text.includes(word))) return [];
        return [{ clip, chosen, published, views: totalViews(chosen.map(({ post }) => post)), ratio: median(chosen.flatMap(({ ratio }) => ratio === null ? [] : [ratio])) }];
    });
    const value = (item: typeof found[number]) => sort === 'latest' ? item.published : sort === 'ratio' ? item.ratio : item.views === null ? null : Number(item.views);
    return found.sort((a, b) => {
        const x = value(a), y = value(b);
        return (x === null || y === null ? Number(x === null) - Number(y === null) : y - x) || b.published - a.published;
    });
}

/** A found clip as the page shows it. Counters add up the chosen platforms that report them; NULL when none does. */
export function describeFound({ clip, chosen, views, ratio }: ReturnType<typeof searchLibrary>[number], order: readonly Platform[]) {
    const posts = chosen.map(({ post }) => post);
    return {
        id: clip.id, published_at: posts[0].published_at, caption: posts.find(post => post.caption)?.caption ?? null,
        duration_sec: clip.posts.find(post => post.duration_sec !== null)?.duration_sec ?? null, covers: clip.covers,
        views, likes: known(posts.map(post => post.likes)), comments: known(posts.map(post => post.comments)), shares: known(posts.map(post => post.shares)),
        ratio: tenth(ratio),
        posts: [...chosen].sort((a, b) => order.indexOf(a.post.platform) - order.indexOf(b.post.platform)).map(({ post, ratio: own }) => ({
            platform: post.platform, url: postLink(post), views: post.views, ratio: tenth(own), engagement_rate: post.engagement_rate, measured_at: post.measured_at,
        })),
    };
}
