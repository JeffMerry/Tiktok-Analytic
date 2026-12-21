import { headers } from "next/headers";
import { TikTokDashboard } from "@/components/tiktok-dashboard";
import { YouTubeDashboard } from "@/components/youtube-dashboard";
import { YouTubeDataDashboard } from "@/components/youtube-data-dashboard";
import { isAnalyticsPreview, isYouTubeProductionEnabled } from "@/lib/analytics-preview";

export default async function Page({ searchParams }: {
  searchParams: Promise<{ platform?: string; account?: string; days?: string; ranking?: string; page?: string }>;
}) {
  const analyticsPreview = isAnalyticsPreview();
  const youtubeProduction = isYouTubeProductionEnabled();
  if (analyticsPreview || youtubeProduction) {
    const showYouTubeSwitch = youtubeProduction ||
      Boolean(process.env.YOUTUBE_PREVIEW_READER_URL && process.env.YOUTUBE_PREVIEW_READER_CA);
    const params = await searchParams;
    const page = /^\d{1,3}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
    return showYouTubeSwitch && params.platform === "youtube"
      ? <YouTubeDataDashboard page={page} />
      : <TikTokDashboard analyticsPreview={analyticsPreview} showYouTubeSwitch={showYouTubeSwitch} />;
  }
  if (process.env.NEXT_PUBLIC_DATA_MODE !== "staging-v2" || process.env.STAGING_FRONTEND_ENABLED !== "true" ||
      process.env.STAGING_COLLECTOR_FRONTEND_ENABLED !== "true") return <TikTokDashboard />;

  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host) ||
      requestHeaders.get("sec-fetch-site") === "cross-site") return <TikTokDashboard />;

  const params = await searchParams;
  return params.platform === "youtube"
    ? <YouTubeDashboard origin={`http://${host}`} accountId={params.account}
        days={params.days === "30" ? 30 : params.days === "90" ? 90 : 7}
        ranking={params.ranking === "gainers" ? "gainers" : "published"} />
    : <TikTokDashboard collectorPreview />;
}
