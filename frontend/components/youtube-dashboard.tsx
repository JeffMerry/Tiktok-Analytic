import Link from "next/link";
import { DashboardPlatformSwitch } from "./dashboard-platform-switch";
import { FollowersChart } from "./followers-chart";
import { Sidebar } from "./sidebar";
import { BaseStatCard } from "./stats/base-stat-card";
import { ProfileCard } from "./stats/profile-card";
import { TopVideosCard, type TopVideoItem } from "./stats/top-videos-card";
import { Topbar } from "./topbar";
import { YouTubeViewsChart } from "./youtube-views-chart";
import { createCollectorApi, type AccountMetric, type Observation, type YouTubeTopVideo } from "@/lib/collector-api";
import { formatCompactMetric, formatMetric, metricInteger, metricRatio, safeChartNumber } from "@/lib/metrics";

type Ranking = "published" | "gainers";
const dateFormat = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" });
const timeFormat = new Intl.DateTimeFormat("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
const atNoon = (date: string) => new Date(`${date}T12:00:00+07:00`);
const dateText = (date: string) => dateFormat.format(atNoon(date));
const previousDate = (date: string) => new Date(atNoon(date).getTime() - 86_400_000).toISOString().slice(0, 10);

function subscriberDifference(current?: Observation<AccountMetric>, prior?: Observation<AccountMetric>) {
  if (!current || !prior || current.source !== prior.source || Date.parse(current.observedAt) <= Date.parse(prior.observedAt)) return null;
  const end = metricInteger(current.metrics.audience.value);
  const start = metricInteger(prior.metrics.audience.value);
  return end === null || start === null ? null : (end - start).toString();
}

function videoCard(video: YouTubeTopVideo, index: number, href: string): TopVideoItem {
  const duration = safeChartNumber(video.durationMs);
  const seconds = duration === null ? null : Math.floor(duration / 1000);
  const thumbnail = URL.parse(video.thumbnail ?? "");
  const cover = thumbnail?.protocol === "https:" && thumbnail.host === "i.ytimg.com" &&
    !thumbnail.username && !thumbnail.password ? thumbnail.href : "";
  return {
    id: video.id, rank: index + 1, title: video.title || video.externalVideoId, thumbnail: cover, url: href,
    duration: seconds === null ? "—" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
    date: video.publishedDate ? dateText(video.publishedDate) : "ไม่ทราบวันเผยแพร่",
    postedTime: video.publishedAt ? timeFormat.format(new Date(video.publishedAt)) : "—",
    views: video.views, viewsFormatted: formatCompactMetric(video.views), likes: formatCompactMetric(video.likes),
    comments: formatCompactMetric(video.comments), shares: "—", engagementRate: "—",
  };
}

export async function YouTubeDashboard({ origin, accountId, days, ranking, hosted = false }: {
  origin: string; accountId?: string; days: 7 | 30 | 90; ranking: Ranking; hosted?: boolean;
}) {
  const home = hosted ? "/youtube-preview" : "/";
  const overviewHref = (account: string, days: number, ranking: Ranking) =>
    `${home}?${new URLSearchParams({ platform: "youtube", account, days: String(days), ...(ranking === "gainers" ? { ranking } : {}) })}`;
  const api = createCollectorApi(origin, hosted);
  const report = await api.accounts("youtube").then(async ({ accounts }) => {
    const current = accounts.find(account => account.id === accountId) ??
      accounts.find(account => account.handle.toLowerCase() === "jjayallday") ?? accounts[0];
    if (!current) return { accounts, current, overview: null, observations: [] };
    const [overview, history] = await Promise.all([api.youtubeOverview(current.id, days), api.accountStats(current.id, days + 1)]);
    return { accounts, current, overview, observations: history.observations };
  }).catch(() => null);
  const current = report?.current;
  const overview = report?.overview;
  const clipsHref = `/staging/platforms?${new URLSearchParams({
    platform: "youtube", ...(current ? { account: current.id } : {}),
  })}`;
  const detailHref = (id: string) => `${clipsHref}&video=${encodeURIComponent(id)}#video-history`;
  const audience = current?.latest?.metrics.audience;
  const audienceByDate = new Map(report?.observations.map(snapshot => [snapshot.date, snapshot]));
  const start = overview?.daily[0]?.date;
  const end = overview?.daily.at(-1)?.date;
  const firstAudience = start ? audienceByDate.get(previousDate(start)) : undefined;
  const lastAudience = end ? audienceByDate.get(end) : undefined;
  const gainedSubscribers = subscriberDifference(lastAudience, firstAudience);
  const currentViews = metricInteger(overview?.comparison.current);
  const previousViews = metricInteger(overview?.comparison.previous);
  const periodChange = currentViews !== null && previousViews !== null && previousViews > BigInt(0)
    ? `${metricRatio((currentViews - previousViews).toString(), previousViews.toString())}%` : "—";
  const approximateGain = gainedSubscribers !== null &&
    [firstAudience, lastAudience].some(snapshot => snapshot?.metrics.audience.status === "rounded");
  const followerPoints = (overview?.daily ?? []).map(({ date }) => ({
    date, followersTotal: audienceByDate.get(date)?.metrics.audience.value ?? null,
    followers: subscriberDifference(audienceByDate.get(date), audienceByDate.get(previousDate(date))),
  }));

  return <div className="flex min-h-svh bg-background">
    <Sidebar youtubeVideosHref={clipsHref} youtubeHomeHref={hosted ? home : undefined} />
    <div className="flex min-w-0 flex-1 flex-col">
      <Topbar rightContent={hosted ? undefined : <DashboardPlatformSwitch selected="youtube" />}>
        <h1 className="page-title">ภาพรวมช่อง YouTube</h1>
      </Topbar>
      <main id="main-content" tabIndex={-1} className="flex-1 space-y-6 px-4 pt-7 pb-24 sm:px-6 lg:px-10 lg:pb-8">
        {!report && <p role="alert" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          โหลดรายงาน YouTube ไม่สำเร็จ กรุณาลองโหลดหน้านี้อีกครั้ง
        </p>}
        {report && !current && <p className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">ยังไม่มีบัญชี YouTube ในฐานข้อมูล staging</p>}
        {current && overview && <>
          <ProfileCard username={current.handle} displayName={current.displayName ?? undefined}
            profileUrl={`https://www.youtube.com/@${encodeURIComponent(current.handle)}`}
            videoCount={overview.trackedClips} videoCountLabel="คลิปที่ติดตาม"
            periodControls={<nav aria-label="ช่วงเวลาของกราฟ" className="flex rounded-lg border border-border bg-card p-1">
              {([7, 30, 90] as const).map(period => <Link key={period} href={overviewHref(current.id, period, ranking)}
                aria-current={period === days ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium ${period === days ? "bg-action text-white" : "text-muted-foreground hover:bg-muted"}`}>{period} วัน</Link>)}
            </nav>} />
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4">
            <nav aria-label="ช่อง YouTube" className="flex flex-wrap gap-2">
              {report.accounts.map(account => <Link key={account.id} href={overviewHref(account.id, days, ranking)}
                aria-current={account.id === current.id ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm ${account.id === current.id
                  ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-muted"}`}>@{account.handle}</Link>)}
            </nav>
            <Link href={clipsHref} className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted">ดูคลิปและสถิติรายคลิป</Link>
          </div>
          <section aria-label="สถานะช่องปัจจุบัน" className="flex flex-wrap gap-x-7 gap-y-2 text-xs text-muted-foreground">
            <span>ผู้ติดตามช่อง <strong className="text-foreground">{audience?.value != null && audience.status === "rounded" ? "≈" : ""}{formatMetric(audience?.value)}</strong></span>
            <span>ยอดวิวสะสม <strong className="text-foreground">{formatMetric(overview.latestViews)}</strong> จาก {formatMetric(overview.measuredClips)} คลิป</span>
          </section>
          <section aria-labelledby="youtube-report-period" className="space-y-4">
            <div>
              <h2 id="youtube-report-period" className="text-base font-semibold">ผลงาน {start && end ? `${dateText(start)} – ${dateText(end)}` : `${days} วัน`}</h2>
              <p className="mt-1 text-xs text-muted-foreground">รวมข้อมูลที่บันทึกไว้วันนี้ ตามเวลาในกรุงเทพฯ</p>
            </div>
            <div className="metric-strip">
              <BaseStatCard title="ผู้ติดตามเพิ่มสุทธิ" value={`${approximateGain ? "≈" : ""}${formatMetric(gainedSubscribers)}`} showChange={false}
                comparisonText={gainedSubscribers === null ? "ยังไม่มีจำนวนผู้ติดตามที่เทียบได้ทั้งสองปลายช่วง" : "เทียบข้อมูลก่อนเริ่มช่วงกับวันสุดท้าย"} />
              <BaseStatCard title="ยอดวิวเพิ่มที่วัดได้" value={formatMetric(overview.observedViews)} showChange={false}
                comparisonText={overview.observedClips ? `รวมคู่ข้อมูลสองวันติดกันจาก ${formatMetric(overview.observedClips)} คลิป` : "ยังไม่มีสองวันติดกันที่เทียบได้"} />
              <BaseStatCard title="คลิปที่เผยแพร่และติดตาม" value={formatMetric(overview.publishedClips)} showChange={false}
                comparisonText="คลิปในฐานข้อมูลที่เผยแพร่ในช่วงที่เลือก" />
              <BaseStatCard title="ยอดวิวเทียบช่วงก่อน" value={periodChange} showChange={false} comparisonText={overview.comparison.clips
                ? `คลิปชุดเดียวกัน ${formatMetric(overview.comparison.clips)} คลิป · ${formatMetric(overview.comparison.current)} เทียบกับ ${formatMetric(overview.comparison.previous)} วิว`
                : "ยังไม่มีคลิปที่เทียบได้ครบทั้งสองช่วง"} />
            </div>
          </section>
          <section aria-labelledby="youtube-views" className="rounded-[20px] border border-border bg-card p-5 sm:p-6">
            <h2 id="youtube-views" className="text-base font-semibold">ยอดวิวเพิ่มรายวัน</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">เทียบยอดของคลิปเดียวกันจากสองวันติดกัน จำนวนคลิปที่เทียบได้อาจต่างกันในแต่ละวัน</p>
            <YouTubeViewsChart points={overview.daily} />
          </section>
          <FollowersChart points={followerPoints} approximate={report.observations.some(snapshot => snapshot.metrics.audience.status === "rounded")} />
          <div className="grid items-start gap-6 xl:grid-cols-3">
            <div className="min-w-0 space-y-3 xl:col-span-2">
              <nav aria-label="จัดอันดับคลิป" className="flex flex-wrap gap-2">
                {([{ value: "published", label: "คลิปที่เผยแพร่ในช่วงนี้" }, { value: "gainers", label: "คลิปที่ยอดวิวเพิ่มสูงสุด" }] as const).map(option =>
                  <Link key={option.value} href={overviewHref(current.id, days, option.value)} aria-current={ranking === option.value ? "page" : undefined}
                    className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm ${ranking === option.value ? "bg-action text-white" : "border border-border bg-card text-muted-foreground"}`}>{option.label}</Link>)}
              </nav>
              {ranking === "published" ? <TopVideosCard videos={overview.topPublished.map((video, index) => videoCard(video, index, detailHref(video.id)))}
                viewAllHref={clipsHref} title="คลิปใหม่ที่ได้ยอดวิวสูงสุด" subtitle="เรียงตามยอดวิวสะสมล่าสุดของคลิปที่เผยแพร่ในช่วงที่เลือก" /> :
                <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6">
                  <h2 className="text-base font-semibold">คลิปที่ยอดวิวเพิ่มสูงสุด</h2>
                  <p className="mt-1 text-xs text-muted-foreground">รวมยอดจากวันที่มีข้อมูลคู่เทียบในช่วงที่เลือก ทั้งคลิปใหม่และคลิปเก่า</p>
                  {overview.topChanges.length ? <ul className="mt-3 divide-y divide-border">
                    {overview.topChanges.map(video => <li key={video.id} className="flex items-start justify-between gap-4 py-4">
                      <div className="min-w-0">
                        <Link href={detailHref(video.id)} className="line-clamp-2 text-sm font-medium hover:underline">{video.title || video.externalVideoId}</Link>
                        <p className="mt-1 text-xs text-muted-foreground">เทียบได้ {video.days} วัน · ข้อมูลถึง {dateText(video.throughDate)}</p>
                      </div>
                      <strong className="shrink-0 text-sm text-primary">+{formatMetric(video.views)}</strong>
                    </li>)}
                  </ul> : <p className="py-8 text-sm text-muted-foreground">ยังไม่พบคลิปที่มียอดวิวเพิ่มจากวันที่เทียบได้</p>}
                </section>}
            </div>
            <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6">
              <h2 className="text-base font-semibold">ผลตอบรับของคลิปใหม่</h2>
              <p className="mt-1 text-xs text-muted-foreground">ยอดสะสมล่าสุดจาก {overview.measuredNewClips} ใน {overview.publishedClips} คลิปที่เผยแพร่ในช่วงนี้</p>
              <dl className="mt-4 divide-y divide-border">
                {([["ยอดวิวมัธยฐาน", overview.medianNewViews], ["ยอดวิวเฉลี่ย", overview.averageNewViews]] as const).map(([label, value]) =>
                  <div key={label} className="flex justify-between gap-3 py-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-display text-sm font-bold">{formatMetric(value)}</dd></div>)}
              </dl>
            </section>
          </div>
        </>}
      </main>
    </div>
  </div>;
}
