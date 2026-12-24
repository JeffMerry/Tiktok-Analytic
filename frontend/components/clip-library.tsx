"use client";

import { type RefObject, Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Heart, MessageCircle, Search, Share2, X } from "lucide-react";
import { ClipDetailDialog } from "@/components/clip-detail";
import { Cover } from "@/components/cover";
import { LoadError } from "@/components/load-error";
import { PlatformFilter } from "@/components/platform-filter";
import { PlatformIcon } from "@/components/platform-icon";
import { Skeleton, SkeletonText } from "@/components/skeleton";
import { useChannel } from "@/components/channel-switch";
import { Topbar } from "@/components/topbar";
import { type ClipFilters, type ClipPage, type ClipSort, formatTimes, getClips, type LibraryClip } from "@/lib/clips";
import { formatCompactMetric, percentMetric } from "@/lib/metrics";
import { PLATFORM_LABELS, PLATFORM_ORDER } from "@/lib/platforms";

const SORTS: [ClipSort, string][] = [["views", "วิวมากสุด"], ["latest", "ล่าสุด"], ["ratio", "เกินปกติ"]];
const DAY = 86_400_000;
/** From this age a reading is dated on the page, since the real figure has probably moved on. */
const OLD_READING = 7 * DAY;
const day = (value: string) => new Date(value).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" });
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const name = (platform: string) => PLATFORM_LABELS[platform] ?? platform;

/** A period is "all", a number of days back from today, or a year. */
function periodDates(period: string): Pick<ClipFilters, "from" | "to"> {
  if (period === "all") return { from: null, to: null };
  if (period.startsWith("y")) return { from: `${period.slice(1)}-01-01`, to: `${period.slice(1)}-12-31` };
  return { from: new Date(Date.now() - (Number(period) - 1) * DAY).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), to: null };
}

function ClipRow({ clip, single, readAt, onOpen }: { clip: LibraryClip; single: boolean; readAt: number; onOpen: () => void }) {
  const old = clip.posts.filter(post => post.measured_at && readAt - Date.parse(post.measured_at) > OLD_READING);
  const counters = [[Heart, "ไลก์", clip.likes], [MessageCircle, "ความคิดเห็น", clip.comments], [Share2, "แชร์", clip.shares]] as const;
  return <li className="grid gap-x-8 gap-y-4 py-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(0,1.2fr)]">
    <Link href={`/videos?clip=${encodeURIComponent(clip.id)}`} scroll={false} prefetch={false} onNavigate={onOpen} className="group flex min-w-0 gap-4 rounded-xl">
      <Cover sources={clip.covers} className="h-24 w-[72px]" />
      <div className="min-w-0 flex-1">
        <h2 className="line-clamp-2 text-sm leading-relaxed font-medium break-words underline-offset-4 group-hover:underline">{clip.caption || "ไม่มีคำบรรยาย"}</h2>
        <p className="mt-1 text-xs text-muted-foreground">ลง {day(clip.published_at)}{clip.duration_sec !== null && clip.duration_sec > 0 && <> <span aria-hidden="true">·</span> ยาว {length(clip.duration_sec)}</>}</p>
        <p className="mt-2 text-xs font-medium text-primary">ดูรายละเอียด</p>
      </div>
    </Link>
    <div className="max-lg:pl-[88px]">
      <p className="tabular-nums"><strong className="font-display text-xl font-semibold">{formatCompactMetric(clip.views)}</strong> <span className="text-sm text-muted-foreground">วิว</span></p>
      <p className="mt-0.5 text-sm tabular-nums text-muted-foreground">{clip.ratio === null ? "ยังเทียบกับปกติไม่ได้"
        : <>{clip.posts.filter(post => post.ratio !== null).length > 1 && "ค่ากลาง "}<span className={clip.ratio >= 2 ? "font-semibold text-chart-2" : "text-foreground"}>{formatTimes(clip.ratio)} เท่า</span>ของปกติ</>}</p>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
        {counters.filter(([, , value]) => value !== null).map(([Icon, label, value]) => <li key={label} className="inline-flex items-center gap-1"><Icon size={12} aria-hidden="true" />{formatCompactMetric(value)}<span className="sr-only"> {label}</span></li>)}
        {single && clip.posts[0].engagement_rate !== null && <li><abbr title="อัตราการมีส่วนร่วม" className="no-underline">ER</abbr> {percentMetric(clip.posts[0].engagement_rate)}</li>}
      </ul>
    </div>
    <div className="min-w-0 max-lg:pl-[80px]">
      <ul className="grid grid-cols-2 gap-x-2 sm:gap-x-4">{clip.posts.map((post, index) => {
        const figures = <><PlatformIcon platform={post.platform} size={14} />{single ? <span>{post.url ? "เปิดใน " : ""}{name(post.platform)}</span> : <>
          <span className="sr-only">{name(post.platform)}</span><span className="font-medium">{formatCompactMetric(post.views)}</span>
          {post.ratio !== null && <span className="text-xs text-muted-foreground">{formatTimes(post.ratio)} เท่า</span>}</>}</>;
        const box = "inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg px-2 text-sm tabular-nums";
        return <li key={index}>{post.url ? <a href={post.url} target="_blank" rel="noopener noreferrer" title={`เปิดใน ${name(post.platform)}`} className={`${box} hover:bg-muted`}>{figures}</a> : <span className={box}>{figures}</span>}</li>;
      })}</ul>
      {old.length > 0 && <p className="mt-1 px-2 text-xs text-muted-foreground">{old.map(post => `ยอด ${name(post.platform)} วัดเมื่อ ${day(post.measured_at!)}`).join(", ")}</p>}
    </div>
  </li>;
}

/** Rows still loading, in the columns of ClipRow. */
function RowsSkeleton({ rows }: { rows: number }) {
  return <ul aria-hidden="true" className="divide-y divide-border">{Array.from({ length: rows }, (_, index) => <li key={index} className="grid gap-x-8 gap-y-4 py-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(0,1.2fr)]">
    <div className="flex gap-4"><Skeleton className="h-24 w-[72px] shrink-0" /><div className="flex-1 pt-1"><SkeletonText lines={2} /><Skeleton className="mt-3 h-3 w-32" /></div></div>
    <div className="space-y-2.5 max-lg:pl-[88px]"><Skeleton className="h-6 w-24" /><Skeleton className="h-3.5 w-32" /><Skeleton className="h-3 w-40 max-w-full" /></div>
    <div className="grid grid-cols-2 content-start gap-x-4 gap-y-4 pt-1 max-lg:pl-[88px]">{[0, 1, 2, 3].map(cell => <Skeleton key={cell} className="h-4 w-24 max-w-full" />)}</div>
  </li>)}</ul>;
}

/** The clip named in the address, if any. Closing goes back when it was opened from the list, so the browser's back button never reopens it. */
function OpenClip({ openedHereRef }: { openedHereRef: RefObject<boolean> }) {
  const router = useRouter();
  const id = useSearchParams().get("clip");
  return id && <ClipDetailDialog key={id} id={id} onClose={() => {
    if (openedHereRef.current) router.back(); else router.replace("/videos", { scroll: false });
    openedHereRef.current = false;
  }} />;
}

export function ClipLibrary() {
  const channel = useChannel();
  const [platforms, setPlatforms] = useState<string[] | null>(null);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [period, setPeriod] = useState("all");
  const [sort, setSort] = useState<ClipSort>("views");
  const [attempt, setAttempt] = useState(0);
  const [wanted, setWanted] = useState(1);
  const [result, setResult] = useState<{ key: string; readAt: number; last: ClipPage; clips: LibraryClip[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Another channel may lack the chosen platforms or year.
  const [filteredFor, setFilteredFor] = useState(channel);
  if (filteredFor !== channel) { setFilteredFor(channel); setPlatforms(null); setPeriod(value => value.startsWith("y") ? "all" : value); setWanted(1); }
  const end = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const openedHereRef = useRef(false);

  // Searches once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => { if (typed.trim() !== search) { setSearch(typed.trim()); setWanted(1); } }, 300);
    return () => clearTimeout(timer);
  }, [typed, search]);

  const key = JSON.stringify([channel, platforms, search, period, sort]);
  const request = `${key}-${wanted}-${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    getClips({ channel, platforms, search, sort, ...periodDates(period) }, wanted, controller.signal).then(page => {
      setFailed(null);
      setResult(before => {
        const kept = wanted > 1 && before?.key === key ? before.clips : [], seen = new Set(kept.map(clip => clip.id));
        return { key, readAt: Date.now(), last: page, clips: [...kept, ...page.clips.filter(clip => !seen.has(clip.id))] };
      });
    }).catch(() => { if (!controller.signal.aborted) setFailed(request); });
    return () => controller.abort();
  }, [request, key, channel, platforms, search, sort, period, wanted]);

  const broken = failed === request, current = result?.key === key;
  const loading = !broken && (!current || result.last.page !== wanted);
  const more = current && !broken && !loading && wanted < result.last.pages;
  useEffect(() => {
    if (!more || !end.current) return;
    const observer = new IntersectionObserver(entries => { if (entries[0].isIntersecting) setWanted(value => value + 1); }, { rootMargin: "400px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [more, wanted]);

  const last = result?.last;
  const available = useMemo(() => PLATFORM_ORDER.filter(platform => !last || last.available.includes(platform)), [last]);
  const selected = available.filter(platform => !platforms || platforms.includes(platform));
  const filtered = search !== "" || period !== "all";
  /** Every change of filter starts again from the first page. */
  const change = (apply: () => void) => { apply(); setWanted(1); };
  const clear = () => change(() => { setTyped(""); setSearch(""); setPeriod("all"); });

  return <div className="flex min-w-0 flex-1 flex-col">
    <Topbar rightContent={<PlatformFilter rightFrom="sm" available={[...available]} selected={selected} onChange={next => change(() => setPlatforms(next.length === available.length ? null : next))} />}>
      <h1 className="page-title max-sm:w-[calc(100vw-2rem)]">Videos</h1>
    </Topbar>
    <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-7 pb-24 sm:px-6 lg:px-10 lg:pb-8">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-64 sm:max-w-md">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted-foreground" />
          <input ref={field} type="text" role="searchbox" enterKeyHint="search" value={typed} maxLength={200} onChange={event => setTyped(event.target.value)} aria-label="ค้นหาคลิป" placeholder="ค้นจากคำบรรยายหรือแฮชแท็ก"
            className="min-h-11 w-full rounded-full border border-border bg-card pr-11 pl-11 text-base placeholder:text-muted-foreground hover:border-input sm:text-sm" />
          {typed && <button type="button" aria-label="ล้างคำค้น" onClick={() => { change(() => { setTyped(""); setSearch(""); }); field.current?.focus(); }}
            className="absolute top-0 right-0 inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"><X size={16} aria-hidden="true" /></button>}
        </div>
        <div className="relative">
          <select value={period} onChange={event => change(() => setPeriod(event.target.value))} aria-label="ช่วงวันที่ลง"
            className="min-h-11 appearance-none rounded-full border border-border bg-card pr-10 pl-4 text-sm font-semibold hover:border-input">
            <option value="all">ลงเมื่อไรก็ได้</option>
            <option value="30">30 วันล่าสุด</option>
            <option value="90">90 วันล่าสุด</option>
            {last?.years.map(year => <option key={year} value={`y${year}`}>ปี {year + 543}</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-muted-foreground" />
        </div>
        <div role="group" aria-label="เรียงตาม" className="flex rounded-full border border-border bg-card p-1 max-sm:w-full">
          {SORTS.map(([value, label]) => <button key={value} type="button" aria-pressed={sort === value} onClick={() => change(() => setSort(value))} className="honey-tab max-sm:flex-1 max-sm:px-2">{label}</button>)}
        </div>
      </div>

      <div className="mt-6 flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <p role="status">{current ? `${last!.total.toLocaleString("en")} คลิป` : broken ? "" : "กำลังโหลดคลิป…"}{current && loading && <span className="sr-only"> กำลังโหลดเพิ่ม</span>}</p>
        {current && sort === "ratio" && last!.total > 0 && <p>“ปกติ” คือค่ากลางของวิวคลิปในบัญชีเดียวกันที่ลงห่างกันไม่เกิน 60 วัน คลิปที่ลงหลายแพลตฟอร์มใช้ค่ากลางของทุกที่</p>}
      </div>

      {/* After the first answer a new filter dims the old rows instead, so the page does not jump. */}
      {!broken && !current && !result?.clips.length && <div className="mt-3 rounded-3xl border border-border bg-card px-4 sm:px-6"><RowsSkeleton rows={6} /></div>}
      {result && !(broken && !current) && result.clips.length > 0 && <section aria-label="รายการคลิป" aria-busy={!current} inert={!current}
        className={`mt-3 rounded-3xl border border-border bg-card px-4 transition-opacity sm:px-6 ${current ? "" : "opacity-40"}`}>
        <ul className="divide-y divide-border">{result.clips.map(clip => <ClipRow key={clip.id} clip={clip} single={result.last.platforms.length === 1} readAt={result.readAt} onOpen={() => { openedHereRef.current = true; }} />)}</ul>
        {current && loading && <div className="border-t border-border"><RowsSkeleton rows={3} /></div>}
      </section>}
      {current && last!.total === 0 && <div className="mt-3 rounded-3xl border border-border bg-card p-6 text-sm">
        <p>ไม่พบคลิปที่ตรงกับตัวกรอง</p>
        {filtered && <button type="button" onClick={clear} className="mt-3 min-h-11 rounded-full border border-border px-4 font-semibold hover:border-input">ล้างตัวกรอง</button>}
      </div>}
      {broken && <div className="mt-6"><LoadError message={current ? "โหลดคลิปเพิ่มไม่สำเร็จ คลิปที่โหลดแล้วอยู่ด้านบน" : "โหลดคลิปไม่สำเร็จ กรุณาลองใหม่"} onRetry={() => setAttempt(value => value + 1)} /></div>}
      {more && <div ref={end} className="flex justify-center py-6">
        <button type="button" onClick={() => setWanted(value => value + 1)} className="min-h-11 rounded-full border border-border bg-card px-5 text-sm font-semibold hover:border-input">โหลดเพิ่ม</button>
      </div>}
    </main>
    {/* Only this part waits for the address, so the list loads without it. */}
    <Suspense><OpenClip openedHereRef={openedHereRef} /></Suspense>
  </div>;
}
