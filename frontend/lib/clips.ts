import { API_BASE_URL } from "@/lib/config";
import type { Metric } from "@/lib/metrics";

/** A multiple of the usual views; one that would round to nothing is said to be under a tenth. */
export const formatTimes = (value: number) => value < 0.1 ? "<0.1" : value.toFixed(1);

export type ClipSort = "views" | "latest" | "ratio";
export interface ClipPost {
  platform: string; url: string | null; views: Metric;
  /** Views as a multiple of the usual for the account's clips around the same time; NULL in the first week or with too few clips. */
  ratio: number | null;
  engagement_rate: Metric; measured_at: string | null;
}
/** One clip with its posts on the chosen platforms. Counters add up the platforms that report them. */
export interface LibraryClip {
  id: string; published_at: string; caption: string | null; duration_sec: number | null; covers: string[];
  views: Metric; likes: Metric; comments: Metric; shares: Metric; ratio: number | null; posts: ClipPost[];
}
export interface ClipFilters { channel: string | null; platforms: string[] | null; search: string; from: string | null; to: string | null; sort: ClipSort }
export interface ClipPage {
  available: string[]; platforms: string[]; /** Years with clips, newest first. */ years: number[];
  total: number; page: number; pages: number; clips: LibraryClip[];
}

export async function getClips(filters: ClipFilters, page: number, signal: AbortSignal): Promise<ClipPage> {
  const params = new URLSearchParams({ sort: filters.sort, page: String(page) });
  if (filters.channel) params.set("creator", filters.channel);
  if (filters.platforms) params.set("platforms", filters.platforms.join(","));
  if (filters.search) params.set("search", filters.search);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  const response = await fetch(`${API_BASE_URL}/social/clips?${params}`, { signal });
  if (!response.ok) throw new Error(`Clips API ${response.status}`);
  return (await response.json() as { data: ClipPage }).data;
}

/** Views gained on one Bangkok day; NULL when unknown. `estimated` is an even share of readings more than a day apart. */
export interface DayGain { date: string; views: number | null; estimated: boolean }
export interface ClipDetailPost extends ClipPost {
  published_at: string; likes: Metric; comments: Metric; shares: Metric; saves: Metric;
  /** How many daily readings there are, and whether the days run from publication. */
  readings: number; fromStart: boolean; days: DayGain[];
}
export interface ClipDetail {
  id: string; published_at: string; caption: string | null; duration_sec: number | null; covers: string[]; views: Metric; posts: ClipDetailPost[];
}

/** NULL when there is no such clip. */
export async function getClip(id: string, signal: AbortSignal): Promise<ClipDetail | null> {
  const response = await fetch(`${API_BASE_URL}/social/clips/${encodeURIComponent(id)}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Clip API ${response.status}`);
  return (await response.json() as { data: ClipDetail }).data;
}
