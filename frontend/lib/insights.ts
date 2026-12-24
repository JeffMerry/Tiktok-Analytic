import { API_BASE_URL } from "@/lib/config";
import { channelQuery } from "@/lib/channel";
import type { Metric } from "@/lib/metrics";

export type Dimension = "length" | "series" | "weekday" | "hour";
/** Clips that share a length, series, weekday or hour. Ratios are multiples of the usual views of clips published around the same time. */
export interface InsightGroup {
  key: string;
  /** Other tags that sit on the same clips. */
  also: string[];
  clips: number; ratio: number | null;
  /** The same figure for every clip outside the group. */
  rest: number | null;
  /** Per cent of the clips that reached at least twice the usual views. */
  doubled: number | null;
  /** False when the group has too few clips to say anything. */
  enough: boolean;
  /** How clearly the group differs from the rest; NULL when it could be chance. */
  signal: "strong" | "some" | null;
  /** Ids of its best clips, to look up in `listed`. */
  top: string[];
}
export interface ClipBrief {
  id: string; published_at: string; caption: string | null; views: Metric; covers: string[];
  links: { platform: string; url: string | null }[];
}
export interface InsightClip extends ClipBrief { ratio: number }
/** A clip of the last two weeks. Each post is compared with earlier posts of its account at the same age. */
export interface RecentClip extends ClipBrief {
  posts: {
    platform: string; views: Metric;
    /** Age in hours at the latest reading. */
    hours: number | null;
    /** NULL on the first day, or while the account has too few daily readings. */
    ratio: number | null;
    /** Views expected two weeks after publishing. */
    forecast: { low: number; middle: number; high: number } | null;
    /** Whether the account has enough daily readings to compare with. */
    comparable: boolean;
  }[];
}
/** Clips on two or more platforms, by where they reached twice the usual views. */
export interface Spread {
  compared: number; everywhere: number; some: number; alone: number;
  aloneOn: Record<string, number>;
  /** The most lopsided of those that did well on one platform only. */
  clips: (ClipBrief & { ratios: Record<string, number> })[];
}
export interface InsightsData {
  from: string; to: string; clips: number; available: string[]; /** The platforms these figures cover. */ platforms: string[];
  groups: Record<Dimension, InsightGroup[]>;
  takeaways: { dimension: Dimension; key: string }[];
  listed: InsightClip[];
  recent: RecentClip[];
  spread: Spread;
}

export async function getInsights(platforms: string[] | null, channel: string | null, signal: AbortSignal): Promise<InsightsData> {
  const response = await fetch(`${API_BASE_URL}/social/insights${platforms ? `?platforms=${platforms.join(",")}` : ""}${channelQuery(channel, platforms ? "&" : "?")}`, { signal });
  if (!response.ok) throw new Error(`Insights API ${response.status}`);
  return (await response.json() as { data: InsightsData }).data;
}
