import { type Metric, metricInteger, metricRatio } from "@/lib/metrics";

export const PLATFORM_ORDER = ["tiktok", "youtube", "instagram", "facebook"] as const;
export const PLATFORM_LABELS: Record<string, string> = { tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" };
export const PLATFORM_COLORS: Record<string, string> = {
  tiktok: "var(--platform-tiktok)", youtube: "var(--platform-youtube)", instagram: "var(--platform-instagram)", facebook: "var(--platform-facebook)",
};
export const OVERVIEW_PERIODS = [7, 30, 90] as const;

/** The public profile page of an account. */
export function profileUrl(platform: string, handle: string): string {
  const path = encodeURIComponent(handle);
  return { tiktok: `https://www.tiktok.com/@${path}`, youtube: `https://www.youtube.com/@${path}`,
    instagram: `https://www.instagram.com/${path}/`, facebook: `https://www.facebook.com/${path}` }[platform] ?? "#";
}

/** Reads `?platforms=tiktok,instagram`; anything else, or nothing valid, means every platform. */
/** The platform shown when the address names none. */
export const DEFAULT_PLATFORM = "tiktok";

/** Platforms in the address: a list, `all`, or NULL for the default. */
export function parsePlatforms(value: string | undefined): string[] | null {
  if (value === "all") return [...PLATFORM_ORDER];
  const chosen = PLATFORM_ORDER.filter(platform => (value ?? "").split(",").includes(platform));
  return chosen.length ? chosen : null;
}

/** Totals of the posts published in a period, from GET /social/overview. NULL sums mean the platform reported none. */
export interface PostTotals {
  published: number; measured: number; rated: number;
  views: Metric; likes: Metric; comments: Metric; shares: Metric; saves: Metric;
  rated_interactions: Metric; rated_views: Metric; engagement_rate: Metric; median_views: Metric;
}
export interface OverviewPost {
  post_id: string; format: string; caption: string | null; url: string | null; thumbnail_url: string | null; published_at: string | null;
  views: Metric; likes: Metric; comments: Metric; shares: Metric; engagement_rate: Metric;
}
export interface GainerPost extends Omit<OverviewPost, "likes" | "comments" | "shares" | "engagement_rate"> { views_gained: Metric }
export interface AccountOverview {
  account: { id: number; platform: string; handle: string; display_name: string | null; avatar_url: string | null; is_verified: boolean };
  latest: { date: string; fetched_at: string; followers: Metric; likes: Metric; views: Metric; posts_count: Metric } | null;
  windowStart: string; retentionDays: number | null; countsShares: boolean;
  followersChange: Metric; followersBaselineDate: string | null; previousFollowersChange: Metric;
  /** Views gained in the window from consecutive post snapshots; `views` is NULL when no day could be measured. */
  viewGains: { views: Metric; measuredDays: number; unmeasured: number; daily: { date: string; views: Metric; measured: number; unmeasured: number }[] };
  previousViewGains: Metric;
  history: { date: string; followers: Metric }[];
  posts: PostTotals; previous: PostTotals | null;
  daily: (PostTotals & { date: string })[];
  topPosts: OverviewPost[];
  topGainers: GainerPost[];
}
/** `from` and `to` are the Bangkok dates of the period, both included; `days` is its length. */
export interface Overview { days: number; today: string; from: string; to: string; accounts: AccountOverview[] }

/** The period the page shows: one of the presets, or a range of dates. */
export type OverviewRange = { days: number } | { from: string; to: string };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the period from the address; anything malformed falls back to 30 days. The API checks the dates themselves. */
export function parseRange(params: { days?: string; from?: string; to?: string }): OverviewRange {
  if (params.from && params.to && DATE.test(params.from) && DATE.test(params.to)) return { from: params.from, to: params.to };
  return { days: OVERVIEW_PERIODS.find(value => String(value) === params.days) ?? 30 };
}

/** The query string of a period, for the API and for links. */
export const rangeQuery = (range: OverviewRange) => "days" in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;

/** Adds the reported values; NULL only when none of them was reported. */
export function sumKnown(values: Metric[]): Metric {
  let total: bigint | null = null;
  for (const value of values) {
    const n = metricInteger(value);
    if (n !== null) total = (total ?? BigInt(0)) + n;
  }
  if (total === null) return null;
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : total.toString();
}

/** Percentage change from `previous` to `current`, as a decimal string, or null when it cannot be computed. */
export function percentChange(current: Metric, previous: Metric): string | null {
  const c = metricInteger(current), p = metricInteger(previous);
  if (c === null || p === null || p <= BigInt(0)) return null;
  const ratio = metricRatio((c - p).toString(), p.toString(), 100, 1);
  return ratio === "—" ? null : ratio;
}
