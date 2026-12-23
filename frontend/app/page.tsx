import { Suspense } from "react";
import { PlatformsDashboard } from "@/components/platforms-dashboard";
import { parsePlatforms, parseRange } from "@/lib/platforms";
import { YouTubeDataDashboard, YouTubeSkeleton, youtubeHandle } from "@/components/youtube-data-dashboard";

export default async function Page({ searchParams }: { searchParams: Promise<{ platform?: string; page?: string; days?: string; from?: string; to?: string; platforms?: string }> }) {
  const youtube = youtubeHandle();
  const params = await searchParams;
  if (youtube && params.platform === "youtube") {
    const page = /^\d{1,3}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
    return <Suspense key={page} fallback={<YouTubeSkeleton />}><YouTubeDataDashboard handle={youtube} page={page} /></Suspense>;
  }
  // Every platform on one page; ?platform=all from older links lands here too.
  return <PlatformsDashboard range={parseRange(params)} platforms={parsePlatforms(params.platforms)} />;
}
