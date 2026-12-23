import { DateRangePicker } from "@/components/date-range-picker";
import { PlatformsOverview } from "@/components/platforms-overview";
import { PlatformsSync } from "@/components/platforms-sync";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { API_BASE_URL } from "@/lib/config";
import { type Overview, type OverviewRange, rangeQuery } from "@/lib/platforms";
import { youtubeHandle } from "@/components/youtube-data-dashboard";

const complete = (overview: Overview) => overview.accounts.every(item => Array.isArray(item.daily) && item.previous !== undefined && item.viewGains !== undefined && Array.isArray(item.topGainers)) && typeof overview.from === "string";

async function readOverview(range: OverviewRange): Promise<Overview | null> {
  const url = `${API_BASE_URL}/social/overview?${rangeQuery(range)}`;
  try {
    // Data changes once a day; a short cache keeps the page fast without hiding a fresh sync for long.
    let response = await fetch(url, { next: { revalidate: 300 } });
    if (!response.ok) return null;
    let overview = (await response.json() as { data: Overview }).data;
    // A response cached from an older backend lacks fields added since: read it again uncached.
    if (!complete(overview)) {
      response = await fetch(url, { cache: "no-store" });
      if (!response.ok) return null;
      overview = (await response.json() as { data: Overview }).data;
      if (!complete(overview)) return null;
    }
    return overview;
  } catch { return null; }
}

/** One page for every platform; the platform filter works on the loaded data without another request. */
export async function PlatformsDashboard({ range, platforms }: { range: OverviewRange; platforms: string[] | null }) {
  const overview = await readOverview(range);
  const key = rangeQuery(range);
  const targets = overview?.accounts.map(item => ({ platform: item.account.platform, handle: item.account.handle })) ?? [];
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <div className="flex min-w-0 flex-1 flex-col">
      <Topbar rightContent={<div className="flex items-center gap-2">
        <DateRangePicker range={range} from={overview?.from} to={overview?.to} today={overview?.today} />
        {targets.length > 0 && <PlatformsSync key={key} targets={targets} placement="button" />}
      </div>}>
        <h1 className="page-title">Overview</h1>
      </Topbar>
      <main id="main-content" tabIndex={-1} className="flex-1 space-y-12 px-4 py-7 pb-24 sm:px-6 lg:px-10">
        {overview === null && <p role="alert" className="rounded-lg border border-border bg-card p-5 text-sm">โหลดข้อมูลภาพรวมไม่สำเร็จ ตรวจช่วงวันที่ที่เลือก (ไม่เกินวันนี้ และยาวไม่เกิน 366 วัน) แล้วลองใหม่</p>}
        {overview && overview.accounts.length === 0 && <p className="rounded-lg border border-border bg-card p-5 text-sm">ยังไม่มีบัญชีที่เปิดใช้งานในระบบ</p>}
        {overview && overview.accounts.length > 0 && <PlatformsOverview key={key} overview={overview} initialPlatforms={platforms}
          youtubeVideosHref={youtubeHandle() ? "/?platform=youtube" : undefined} />}
        {targets.length > 0 && <PlatformsSync key={`status-${key}`} targets={targets} placement="status" />}
      </main>
    </div>
  </div>;
}
