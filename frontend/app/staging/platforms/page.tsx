import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { createCollectorApi, type CollectorMetric, type CollectorPlatform, type CollectorPublication, type VideoMetric, type ViewChange } from "@/lib/collector-api";
import { formatMetric } from "@/lib/metrics";
import { isHostedYouTubePreview } from "@/lib/youtube-preview";

export const dynamic = "force-dynamic";
const pagePath = "/staging/platforms";
const platformNames: Record<CollectorPlatform, string> = { tiktok: "TikTok", youtube: "YouTube" };
const platforms = Object.keys(platformNames) as CollectorPlatform[];
const videoLabels: Record<VideoMetric, string> = {
  views: "ยอดดู", likes: "ไลก์", comments: "ความคิดเห็น", shares: "แชร์", saves: "บันทึก",
};
const videoKeys = Object.keys(videoLabels) as VideoMetric[];
const dateFormatter = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" });
const timeFormatter = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });

function metricText(metric: CollectorMetric | undefined) {
  const value = formatMetric(metric?.value);
  return metric?.value != null && metric.status === "rounded" ? `≈${value}` : value;
}

function MetricValue({ metric }: { metric?: CollectorMetric }) {
  return <>{metricText(metric)}{metric?.status === "precision_unknown" && metric.value !== null &&
    <span className="ml-1 text-xs text-muted-foreground" title="แหล่งข้อมูลไม่ได้ระบุความแม่นยำ">*</span>}</>;
}

function SevenDayViews({ change }: { change: ViewChange | null }) {
  if (!change) return <span className="text-muted-foreground" aria-label="ยังไม่มีสถิติข้ามวันที่เทียบกันได้">—</span>;
  return <div title={`${dateFormatter.format(new Date(change.fromObservedAt))} ถึง ${dateFormatter.format(new Date(change.toObservedAt))}`}>
    <span className="font-semibold tabular-nums">{change.views === "0" ? "" : "+"}{formatMetric(change.views)}</span>
    <div className="mt-1 whitespace-nowrap text-xs leading-relaxed text-muted-foreground">
      <div>{change.fromDate} {timeFormatter.format(new Date(change.fromObservedAt))}</div>
      <div>ถึง {change.toDate} {timeFormatter.format(new Date(change.toObservedAt))} น.</div>
    </div>
  </div>;
}

function clipLink(video: CollectorPublication) {
  if (!video.canonicalUrl) return null;
  const host = video.platform === "tiktok" ? "www.tiktok.com" : "www.youtube.com";
  try {
    const url = new URL(video.canonicalUrl);
    return url.protocol === "https:" && url.host === host && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function PlatformNavigation({ selected }: { selected: CollectorPlatform }) {
  return <nav aria-label="แพลตฟอร์ม" className="mt-5 flex gap-5 border-b border-border">
    {platforms.map(platform => <Link key={platform} href={`${pagePath}?platform=${platform}`}
      aria-current={platform === selected ? "page" : undefined}
      className={`inline-flex min-h-11 items-center border-b-2 px-2 pb-1 text-sm font-semibold ${platform === selected ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
      {platformNames[platform]}
    </Link>)}
  </nav>;
}

async function loadDashboard(api: ReturnType<typeof createCollectorApi>, requested: CollectorPlatform | undefined,
    accountId: string | undefined, page: number, videoId: string | undefined) {
  const { accounts } = await api.accounts(requested ?? (accountId ? undefined : "tiktok"));
  const requestedAccount = accounts.find(account => account.id === accountId);
  const platform = requested ?? requestedAccount?.platform ?? "tiktok";
  const matchedAccounts = accounts.filter(account => account.platform === platform);
  const current = matchedAccounts.find(account => account.id === accountId) ?? matchedAccounts[0];
  if (!current) return { platform, current: null };
  const [publications, accountHistory] = await Promise.all([api.publications(current.id, page), api.accountStats(current.id)]);
  const videoHistory = typeof videoId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(videoId)
    ? await api.publicationStats(current.id, videoId).catch(() => null) : null;
  const selected = videoHistory?.publication;
  return { platform, accounts: matchedAccounts, current, publications, accountHistory, selected, videoHistory };
}

export default async function PlatformPage({ searchParams }: {
  searchParams: Promise<{ platform?: string; account?: string; page?: string; video?: string }>;
}) {
  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "";
  const hosted = isHostedYouTubePreview(host);
  const local = process.env.NEXT_PUBLIC_DATA_MODE === "staging-v2" && process.env.STAGING_FRONTEND_ENABLED === "true" &&
    process.env.STAGING_COLLECTOR_FRONTEND_ENABLED === "true" && /^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host);
  if ((!hosted && !local) ||
      requestHeaders.get("sec-fetch-site") === "cross-site") notFound();
  const api = createCollectorApi(hosted ? "" : `http://${host}`, hosted);
  const params = await searchParams;
  const page = typeof params.page === "string" && /^[1-9][0-9]{0,2}$/.test(params.page) ? Number(params.page) : 1;
  const requestedPlatform = hosted ? "youtube" : params.platform === "tiktok" || params.platform === "youtube" ? params.platform : undefined;

  const dashboard = await loadDashboard(api, requestedPlatform, params.account, page, params.video).catch(() => undefined);
  if (dashboard === undefined) return <main id="main-content" className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-8">
    <h1 className="page-title">คลิปและสถิติรายบัญชี</h1>
    <p role="alert" className="mt-4 text-muted-foreground">โหลดข้อมูลไม่ได้ ตรวจว่า API ของ local staging เปิดอยู่ แล้วลองโหลดหน้านี้ใหม่</p>
  </main>;
  if (!dashboard.current) return <main id="main-content" className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-8">
      <h1 className="page-title">คลิปและสถิติรายบัญชี</h1>
      {!hosted && <PlatformNavigation selected={dashboard.platform} />}
      <p className="mt-4 text-muted-foreground">ยังไม่มีข้อมูลบัญชี {platformNames[dashboard.platform]} ในฐานข้อมูล staging</p>
  </main>;
  const { accounts, current, platform, publications, accountHistory, selected, videoHistory } = dashboard;
    const showsViewChange = platform === "youtube";
    const audienceLabel = current.audienceKind === "followers" ? "ผู้ติดตาม" : "ผู้ติดตามช่อง";
    const latest = current.latest;
    const showsUncertainMetrics = [...publications.items.map(video => video.latest), ...(videoHistory?.observations ?? [])]
      .some(item => item && Object.values(item.metrics).some(metric => metric.status === "precision_unknown"));
    const href = (number: number, video?: string) => `${pagePath}?${new URLSearchParams({
      platform, account: current.id, page: String(number), ...(video ? { video } : {}),
    })}`;

    return (
      <main id="main-content" className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-8 sm:py-12">
        <h1 className="page-title">คลิปและสถิติรายบัญชี</h1>
        {!hosted && <PlatformNavigation selected={platform} />}
        {accounts.length > 1 && <nav aria-label="บัญชี" className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
          {accounts.map(account => <Link key={account.id} href={`${pagePath}?${new URLSearchParams({ platform, account: account.id })}`}
            aria-current={account.id === current.id ? "page" : undefined}
            className={`inline-flex min-h-11 items-center border-b-2 px-1 pb-1 text-sm font-semibold ${account.id === current.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            @{account.handle}
          </Link>)}
        </nav>}
        <section className="mt-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b border-border pb-5" aria-label="ข้อมูลบัญชี">
          {platform === "youtube" && <Link href={`${hosted ? "/youtube-preview" : "/"}?${new URLSearchParams({ platform, account: current.id })}`}
            className="order-last inline-flex min-h-11 items-center text-sm text-primary hover:underline">กลับไปภาพรวมช่อง YouTube</Link>}
          <div>
            <h2 className="text-lg font-semibold">{current.displayName || `@${current.handle}`}</h2>
            <p className="text-sm text-muted-foreground">{platformNames[current.platform]} / @{current.handle}</p>
            {latest && <p className="mt-2 text-xs text-muted-foreground">เก็บสถิติล่าสุด {dateFormatter.format(new Date(latest.observedAt))}</p>}
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <div><dt className="text-xs text-muted-foreground">{audienceLabel}</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums"><MetricValue metric={latest?.metrics.audience} /></dd></div>
            <div><dt className="text-xs text-muted-foreground">จำนวนคลิปที่แพลตฟอร์มรายงาน</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums"><MetricValue metric={latest?.metrics.publications} /></dd></div>
          </dl>
        </section>

        <section className="mt-7" aria-labelledby="publication-heading">
          <h2 id="publication-heading" className="mb-3 text-lg font-semibold">วิดีโอและสถิติล่าสุด</h2>
          {publications.items.length ? <div className="overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} aria-label="รายการวิดีโอ เลื่อนแนวนอนเพื่อดูทุกสถิติ">
            <table className={`w-full text-sm ${showsViewChange ? "min-w-[66rem]" : "min-w-[46rem]"}`}>
              <thead className="bg-muted text-muted-foreground">
                <tr><th scope="col" className="px-4 py-3 text-left">วิดีโอ</th>
                  {videoKeys.map(key => <th key={key} scope="col" className="px-4 py-3 text-right">{videoLabels[key]}</th>)}
                  {showsViewChange && <th scope="col" className="whitespace-nowrap px-4 py-3 text-right">ยอดวิวเพิ่ม (สูงสุด 7 วัน)</th>}
                  <th scope="col" className="px-4 py-3 text-right">รายวัน</th></tr>
              </thead>
              <tbody>{publications.items.map(video => {
                const url = clipLink(video);
                const title = video.title || video.description?.split("\n")[0] || video.externalVideoId;
                return <tr key={video.id} className="border-t border-border">
                  <th scope="row" className="w-[40%] px-4 py-3 text-left font-medium">
                    {url ? <a href={url} target="_blank" rel="noreferrer" className="line-clamp-2 hover:underline">{title}</a> : <span className="line-clamp-2">{title}</span>}
                    <p className="mt-1 text-xs text-muted-foreground">{video.publishedDate ??
                      (video.publishedAt ? dateFormatter.format(new Date(video.publishedAt)) : "ไม่พบวันเผยแพร่")}</p>
                  </th>
                  {videoKeys.map(key => <td key={key} className="px-4 py-3 text-right tabular-nums"><MetricValue metric={video.latest?.metrics[key]} /></td>)}
                  {showsViewChange && <td className="px-4 py-3 text-right"><SevenDayViews change={video.viewsChange7d} /></td>}
                  <td className="px-4 py-3 text-right"><Link href={`${href(page, video.id)}#video-history`}
                    className="inline-flex min-h-9 items-center text-primary hover:underline">ดูรายวัน</Link></td>
                </tr>;
              })}</tbody>
            </table>
          </div> : <p className="text-sm text-muted-foreground">ยังไม่มีคลิปในหน้านี้</p>}
          {showsUncertainMetrics && <p className="mt-2 text-xs text-muted-foreground">* แหล่งข้อมูลไม่ได้ระบุความแม่นยำของตัวเลข</p>}
          {showsViewChange && publications.items.some(video => !video.viewsChange7d) &&
            <p className="mt-2 text-xs text-muted-foreground">ขีดหมายถึงยังไม่มีสถิติข้ามวันที่เทียบกันได้</p>}
          {(page > 1 || publications.pagination.hasNextPage) && <nav aria-label="หน้ารายการวิดีโอ" className="mt-3 flex justify-end gap-4 text-sm">
            {page > 1 && <Link className="text-primary hover:underline" href={href(page - 1)}>หน้าก่อนหน้า</Link>}
            {publications.pagination.hasNextPage && <Link className="text-primary hover:underline" href={href(page + 1)}>หน้าถัดไป</Link>}
          </nav>}
        </section>

        <section id="video-history" className="mt-8" aria-labelledby="history-heading">
          <h2 id="history-heading" className="text-lg font-semibold">{selected ? `สถิติรายวันของคลิป ${selected.externalVideoId}` : "สถิติรายวันของบัญชี"}</h2>
          {selected && <Link className="mt-1 inline-block text-sm text-primary hover:underline" href={`${href(page)}#video-history`}>กลับไปดูสถิติบัญชี</Link>}
          {videoHistory ? (videoHistory.observations.length ? <div className="mt-3 overflow-x-auto" tabIndex={0} aria-label="สถิติรายวันของคลิป">
            <table className="w-full min-w-[36rem] text-sm">
              <thead><tr className="text-muted-foreground"><th scope="col" className="py-2 text-left">วันที่</th>
                {videoKeys.map(key => <th key={key} scope="col" className="py-2 text-right">{videoLabels[key]}</th>)}</tr></thead>
              <tbody>{videoHistory.observations.map(entry => <tr key={entry.date} className="border-t border-border">
                <th scope="row" className="py-2 text-left font-normal">{entry.date}</th>
                {videoKeys.map(key => <td key={key} className="py-2 text-right tabular-nums"><MetricValue metric={entry.metrics[key]} /></td>)}
              </tr>)}</tbody>
            </table>
          </div> : <p className="mt-3 text-sm text-muted-foreground">ยังไม่มีสถิติรายวันของคลิปนี้ในช่วง 7 วันที่ผ่านมา</p>)
            : accountHistory.observations.length ? <dl className="mt-3 max-w-sm text-sm">
              {accountHistory.observations.map(entry => <div key={entry.date} className="flex justify-between border-t border-border py-2">
                <dt>{entry.date}</dt><dd><MetricValue metric={entry.metrics.audience} /> {audienceLabel}</dd>
              </div>)}</dl>
              : <p className="mt-3 text-sm text-muted-foreground">ยังไม่มีสถิติบัญชีในช่วง 7 วันที่ผ่านมา</p>}
        </section>
      </main>
    );
}
