import { isAnalyticsPreview } from "@/lib/analytics-preview";

const reportPaths = {
  overview: "analytics/overview/jjayallday",
  sync: "sync/jjayallday",
} as const;

export async function GET(request: Request, { params }: { params: Promise<{ report: string }> }) {
  if (!isAnalyticsPreview()) return new Response(null, { status: 404 });
  const { report } = await params;
  if (report !== "overview" && report !== "sync") return new Response(null, { status: 404 });
  const origin = "https://tiktok-analytic.duckdns.org";
  const url = new URL("/api/" + reportPaths[report], origin);
  if (report === "overview") {
    const days = new URL(request.url).searchParams.get("days") ?? "30";
    if (!["7", "30", "90"].includes(days)) return new Response(null, { status: 400 });
    url.searchParams.set("days", days);
  }
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
      return new Response(null, { status: 502 });
    }
    return new Response(response.body, {
      headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
