import { TikTokDashboard } from "@/components/tiktok-dashboard";
import { YouTubeDataDashboard, youtubeHandle } from "@/components/youtube-data-dashboard";

export default async function Page({ searchParams }: { searchParams: Promise<{ platform?: string; page?: string }> }) {
  const youtube = youtubeHandle();
  const params = await searchParams;
  if (youtube && params.platform === "youtube") {
    const page = /^\d{1,3}$/.test(params.page ?? "") ? Math.max(1, Number(params.page)) : 1;
    return <YouTubeDataDashboard handle={youtube} page={page} />;
  }
  return <TikTokDashboard showYouTubeSwitch={Boolean(youtube)} />;
}
