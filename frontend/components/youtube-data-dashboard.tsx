import Link from "next/link";
import { DashboardPlatformSwitch } from "@/components/dashboard-platform-switch";
import { Skeleton, SkeletonText } from "@/components/skeleton";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { API_BASE_URL } from "@/lib/config";
import { formatMetric, percentMetric, type Metric } from "@/lib/metrics";

type Account = { handle: string; display_name: string | null };
type Snapshot = { date: string; followers: Metric; views: Metric; posts_count: Metric };
type Summary = { account: Account; latest: Snapshot | null; postsTracked: number; retentionDays: number | null };
type Post = {
  post_id: string; caption: string | null; url: string | null; published_date: string | null; record_date: string | null;
  views: Metric; likes: Metric; comments: Metric; engagement_rate: Metric;
};
type Page = { data: Post[]; pagination: { page: number; totalPages: number } };

/** The handle in the address, or YOUTUBE_HANDLE for older links that name none. Server-only. */
export function youtubeHandle(asked: string | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const handle = (asked ?? env.YOUTUBE_HANDLE)?.normalize("NFC").trim().replace(/^@/, "").toLowerCase();
  return handle && /^[\p{L}\p{M}\p{N}_.-]{3,100}$/u.test(handle) ? handle : null;
}

async function read<T>(path: string): Promise<T> {
  // Data changes once a day; a short cache keeps the page fast without hiding a fresh sync for long.
  const response = await fetch(`${API_BASE_URL}/social/youtube/${path}`, { next: { revalidate: 300 } });
  if (!response.ok) throw new Error(`YouTube API ${response.status}`);
  return response.json() as Promise<T>;
}

/** The YouTube page while its channel and clips load. */
export function YouTubeSkeleton() {
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <div className="flex min-w-0 flex-1 flex-col">
      <Topbar rightContent={<DashboardPlatformSwitch selected="youtube" />}>
        {/* On phones the switch beside it already says YouTube. */}
        <h1 className="page-title max-sm:sr-only">YouTube Overview</h1>
      </Topbar>
      <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-7 pb-24 sm:px-6 lg:px-10">
        <p role="status" className="sr-only">กำลังโหลดสถิติ YouTube…</p>
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <div className="border-b border-border p-5"><Skeleton className="h-6 w-56 max-w-full" /><Skeleton className="mt-3 h-3.5 w-72 max-w-full" /></div>
          <div className="grid grid-cols-1 gap-px border-b border-border bg-border sm:grid-cols-3">
            {[0, 1, 2].map(index => <div key={index} className="space-y-3 bg-card p-5"><Skeleton className="h-3.5 w-24" /><Skeleton className="h-7 w-28" /></div>)}
          </div>
          <div className="divide-y divide-border">{Array.from({ length: 8 }, (_, index) => <div key={index} className="flex items-center gap-8 px-5 py-4">
            <SkeletonText lines={1} className="max-w-md flex-1" />{[0, 1, 2, 3].map(cell => <Skeleton key={cell} className="h-3.5 w-14 max-md:hidden" />)}</div>)}</div>
        </div>
      </main>
    </div>
  </div>;
}

export async function YouTubeDataDashboard({ handle, page }: { handle: string; page: number }) {
  const [summary, posts] = await Promise.all([
    read<{ data: Summary }>(encodeURIComponent(handle)).then(body => body.data).catch(() => null),
    read<Page>(`${encodeURIComponent(handle)}/posts?page=${page}`).catch(() => null),
  ]);
  const pageHref = (value: number) => `/?platform=youtube&handle=${encodeURIComponent(handle)}&page=${value}`;
  const stats = summary && [
    ["ผู้ติดตาม", summary.latest?.followers],
    ["ยอดวิวรวมของช่อง", summary.latest?.views],
    ["คลิปทั้งหมด", summary.latest?.posts_count],
  ] as const;
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <div className="flex min-w-0 flex-1 flex-col">
      <Topbar rightContent={<DashboardPlatformSwitch selected="youtube" />}>
        {/* On phones the switch beside it already says YouTube. */}
        <h1 className="page-title max-sm:sr-only">YouTube Overview</h1>
      </Topbar>
      <main id="main-content" tabIndex={-1} className="flex-1 space-y-6 px-4 py-7 pb-24 sm:px-6 lg:px-10">
        <section className="rounded-2xl border border-border bg-card">
          <div className="border-b border-border p-5">
            <h2 className="text-lg font-semibold">
              {summary?.account.display_name ?? handle} <span className="text-muted-foreground">@{handle}</span>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              สถิติจาก YouTube Data API{summary?.latest ? ` อัปเดตล่าสุด ${summary.latest.date}` : ""}
              {summary?.retentionDays ? ` เก็บย้อนหลัง ${summary.retentionDays} วันตามนโยบาย YouTube` : ""}
            </p>
          </div>
          {stats && <dl className="grid grid-cols-1 gap-px border-b border-border bg-border sm:grid-cols-3">
            {stats.map(([label, value]) => <div key={label} className="bg-card p-5">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatMetric(value)}</dd>
            </div>)}
          </dl>}
          {posts === null ? <p className="p-5 text-sm" role="alert">โหลดสถิติ YouTube ไม่สำเร็จ</p> :
            posts.data.length === 0 ? <p className="p-5 text-sm">ไม่มีสถิติคลิปในหน้านี้</p> :
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-border text-left text-muted-foreground">
                    {["คลิป", "วันเผยแพร่", "วันที่เก็บสถิติ", "วิว", "ไลก์", "คอมเมนต์", "ER"].map(field =>
                      <th key={field} className="whitespace-nowrap px-5 py-3" scope="col">{field}</th>)}
                  </tr></thead>
                  <tbody>{posts.data.map(row => <tr key={row.post_id} className="border-b border-border last:border-0">
                    <td className="min-w-48 px-5 py-3">
                      <a className="hover:underline" href={row.url ?? "https://www.youtube.com/watch?v=" + encodeURIComponent(row.post_id)}>{row.caption ?? row.post_id}</a>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3">{row.published_date ?? "—"}</td>
                    <td className="whitespace-nowrap px-5 py-3">{row.record_date ?? "—"}</td>
                    {[row.views, row.likes, row.comments].map((value, index) =>
                      <td key={index} className="px-5 py-3 tabular-nums">{formatMetric(value)}</td>)}
                    <td className="px-5 py-3 tabular-nums">{percentMetric(row.engagement_rate)}</td>
                  </tr>)}</tbody>
                </table>
              </div>}
        </section>
        {posts && posts.pagination.totalPages > 1 && <nav aria-label="หน้ารายการคลิป" className="flex gap-5 text-sm">
          {page > 1 && <Link className="underline" href={pageHref(page - 1)}>ก่อนหน้า</Link>}
          <span className="text-muted-foreground">หน้า {posts.pagination.page} / {posts.pagination.totalPages}</span>
          {page < posts.pagination.totalPages && <Link className="underline" href={pageHref(page + 1)}>ถัดไป</Link>}
        </nav>}
      </main>
    </div>
  </div>;
}
