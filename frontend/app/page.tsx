import { Suspense } from "react";
import { cookies } from "next/headers";
import { PlatformsDashboard } from "@/components/platforms-dashboard";
import { CHANNEL_COOKIE, channelSlug } from "@/lib/channel";
import { parsePlatforms, parseRange } from "@/lib/platforms";
import { YouTubeDataDashboard, YouTubeSkeleton, youtubeHandle } from "@/components/youtube-data-dashboard";

export default async function Page({ searchParams }: { searchParams: Promise<{ platform?: string; handle?: string; page?: string; days?: string; from?: string; to?: string; platforms?: string }> }) {
  const params = await searchParams;
  const youtube = youtubeHandle(params.handle);
  if (youtube && params.platform === "youtube") {
    const page = /^\d{1,3}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
    return <Suspense key={`${youtube}-${page}`} fallback={<YouTubeSkeleton />}><YouTubeDataDashboard handle={youtube} page={page} /></Suspense>;
  }
  // Every platform on one page; ?platform=all from older links lands here too.
  return <PlatformsDashboard channel={channelSlug((await cookies()).get(CHANNEL_COOKIE)?.value)} range={parseRange(params)} platforms={parsePlatforms(params.platforms)} />;
}
