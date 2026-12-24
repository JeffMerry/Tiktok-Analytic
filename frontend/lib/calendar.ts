import { API_BASE_URL } from "@/lib/config";
import { channelQuery } from "@/lib/channel";
import type { Metric } from "@/lib/metrics";

export interface CalendarPost {
  account_id: string | number; platform: string; handle: string; post_id: string; format: string; url: string | null; published_at: string;
  views: Metric; likes: Metric; comments: Metric; shares: Metric; saves: Metric; engagement_rate: Metric; measured_at: string | null;
  /** Views as a multiple of the account's median post in the 90 days before; NULL when there is too little to compare. */
  typical_ratio: number | null;
}
/** One clip with its post on each platform, dated (Bangkok) by the first of them. */
export interface CalendarClip {
  id: string; date: string; published_at: string; caption: string | null; duration_sec: number | null;
  /** Cover links to try in order; platform links can expire. */
  covers: string[];
  posts: CalendarPost[];
}
/** A clip's date and its views per platform; a platform it was not found on has no key. */
export interface ClipViews { date: string; views: Record<string, Metric> }
/** GET /social/calendar: one month in full, with the month before and the whole year in brief. */
export interface CalendarData {
  year: number; month: number; today: string;
  accounts: { id: string | number; platform: string; handle: string; first_post_date: string | null }[];
  clips: CalendarClip[];
  previousClips: ClipViews[];
  yearClips: ClipViews[];
  followers: { platform: string; account_id: string | number; date: string; change: Metric }[];
}

export async function getCalendar(year: number, month: number, channel: string | null, signal: AbortSignal): Promise<CalendarData> {
  const response = await fetch(`${API_BASE_URL}/social/calendar?year=${year}&month=${month}${channelQuery(channel, "&")}`, { signal });
  if (!response.ok) throw new Error(`Calendar API ${response.status}`);
  return (await response.json() as { data: CalendarData }).data;
}
