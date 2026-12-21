import { handleStagingRequest } from "./staging-proxy";
import { readHostedYouTube } from "./youtube-preview";

export type CollectorPlatform = "tiktok" | "youtube";
export type CollectorMetric = { value: string | null; status: string | null };
export type Observation<K extends string> = { date: string; observedAt: string; source: string; metrics: Record<K, CollectorMetric> };
export type AccountMetric = "audience" | "views" | "likes" | "publications";
export type VideoMetric = "views" | "likes" | "comments" | "shares" | "saves";
export type ViewChange = { views: string; days: number; fromDate: string; toDate: string; fromObservedAt: string; toObservedAt: string };
export type DailyViews = { date: string; views: string | null; clips: number };
export type YouTubeTopVideo = {
  id: string; externalVideoId: string; title: string | null; publishedAt: string | null; publishedDate: string | null;
  durationMs: string | null; thumbnail: string | null; views: string; likes: string | null; comments: string | null;
};
export type YouTubeViewGainer = {
  id: string; externalVideoId: string; title: string | null; views: string; days: number; throughDate: string;
};
export type YouTubeOverview = {
  trackedClips: number; measuredClips: number; latestViews: string | null; daily: DailyViews[];
  observedViews: string | null; observedClips: number; publishedClips: number;
  measuredNewClips: number; averageNewViews: string | null; medianNewViews: string | null;
  comparison: { current: string | null; previous: string | null; clips: number };
  topPublished: YouTubeTopVideo[]; topChanges: YouTubeViewGainer[];
};

export interface CollectorAccount {
  id: string;
  platform: CollectorPlatform;
  handle: string;
  displayName: string | null;
  audienceKind: "followers" | "subscribers";
  latest: Observation<AccountMetric> | null;
}

export interface CollectorPublication {
  id: string;
  platform: CollectorPlatform;
  externalVideoId: string;
  title: string | null;
  description: string | null;
  canonicalUrl: string | null;
  publishedAt: string | null;
  publishedDate: string | null;
  latest: Observation<VideoMetric> | null;
  viewsChange7d: ViewChange | null;
}

export function createCollectorApi(origin: string, hosted = false) {
  async function get<T>(parts: string[], params?: Record<string, string>): Promise<T> {
    const readLocal = async () => {
      const url = new URL(`/api/staging/collectors/${parts.map(encodeURIComponent).join("/")}`, origin);
      if (params) url.search = new URLSearchParams(params).toString();
      const response = await handleStagingRequest(new Request(url), ["collectors", ...parts]);
      if (!response.ok) throw new Error("Collector staging API unavailable");
      return await response.json();
    };
    const body = (hosted ? await readHostedYouTube(parts, params) : await readLocal()) as { apiVersion?: number; status?: string; data?: T };
    if (body.apiVersion !== 2 || body.status !== "Success" || body.data == null) throw new Error("Invalid collector response");
    return body.data;
  }
  return {
    accounts: (platform?: CollectorPlatform) =>
      get<{ accounts: CollectorAccount[] }>(["accounts"], platform ? { platform } : undefined),
    publications: (account: string, page: number) =>
      get<{ items: CollectorPublication[]; pagination: { page: number; hasNextPage: boolean } }>(
        ["accounts", account, "publications"], { page: String(page) },
      ),
    accountStats: (account: string, days?: number) => get<{ observations: Observation<AccountMetric>[] }>(
      ["accounts", account, "stats"], days === undefined ? undefined : { days: String(days) },
    ),
    youtubeOverview: (account: string, days: number) =>
      get<YouTubeOverview>(["accounts", account, "overview"], { days: String(days) }),
    publicationStats: (account: string, publication: string) =>
      get<{ publication: Pick<CollectorPublication, "id" | "title" | "externalVideoId">; observations: Observation<VideoMetric>[] }>(
        ["accounts", account, "publications", publication, "stats"],
      ),
  };
}
