import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { YouTubeDashboard } from "@/components/youtube-dashboard";
import { isHostedYouTubePreview } from "@/lib/youtube-preview";

export default async function YouTubePreviewPage({ searchParams }: {
  searchParams: Promise<{ account?: string; days?: string; ranking?: string }>;
}) {
  const request = await headers();
  if (!isHostedYouTubePreview(request.get("host") ?? "") || request.get("sec-fetch-site") === "cross-site") notFound();
  const params = await searchParams;
  return <YouTubeDashboard origin="" hosted accountId={params.account}
    days={params.days === "90" ? 90 : params.days === "30" ? 30 : 7}
    ranking={params.ranking === "gainers" ? "gainers" : "published"} />;
}
