"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Flame, Heart, MessageCircle, Share2 } from "lucide-react";
import { Cover } from "@/components/cover";
import { ExpandableCaption } from "@/components/expandable-caption";
import { LoadError } from "@/components/load-error";
import { PlatformFilter } from "@/components/platform-filter";
import { PlatformIcon } from "@/components/platform-icon";
import { Skeleton, SkeletonText } from "@/components/skeleton";
import { useChannel } from "@/components/channel-switch";
import { Topbar } from "@/components/topbar";
import { type CalendarClip, type CalendarData, type CalendarPost, type ClipViews, getCalendar } from "@/lib/calendar";
import { formatCompactMetric, formatMetric, metricSign, percentMetric, safeChartNumber } from "@/lib/metrics";
import { PLATFORM_LABELS, PLATFORM_ORDER, sumKnown } from "@/lib/platforms";

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const WEEKDAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const CLIPS_IN_CELL = 2;
/** A post is a hit at this many times its account's usual views; from NOTABLE the multiple is worth showing. */
const HIT = 3, NOTABLE = 1.5;
const HEAT = ["var(--heat-1)", "var(--heat-2)", "var(--heat-3)", "var(--heat-4)"];

const pad = (value: number) => String(value).padStart(2, "0");
const time = (value: string) => new Date(value).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hour12: false });
const length = (seconds: number | null) => seconds ? `${Math.floor(seconds / 60)}:${pad(seconds % 60)}` : null;
const name = (platform: string) => PLATFORM_LABELS[platform] ?? platform;
const shortMonth = (year: number, month: number) => new Date(year, month - 1, 1).toLocaleDateString("th-TH", { month: "short" });
const isHit = (clip: CalendarClip) => clip.posts.some(post => (post.typical_ratio ?? 0) >= HIT);
const views = (clip: CalendarClip) => sumKnown(clip.posts.map(post => post.views));

function PostRow({ post, showHandle }: { post: CalendarPost; showHandle: boolean }) {
  const label = `${name(post.platform)}${showHandle ? ` @${post.handle}` : ""}`;
  return <li className="py-3">
    <div className="flex items-center justify-between gap-3">
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <PlatformIcon platform={post.platform} size={14} />
        {post.url
          ? <a href={post.url} target="_blank" rel="noopener noreferrer" aria-label={`เปิดคลิปใน ${label}`} className="inline-flex min-w-0 items-center gap-0.5 font-medium underline-offset-4 hover:underline">
            <span className="truncate">{label}</span><ArrowUpRight size={13} aria-hidden="true" className="shrink-0 text-muted-foreground" /></a>
          : <span className="truncate font-medium">{label}</span>}
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{time(post.published_at)}</span>
      </span>
      <span className="shrink-0 font-display text-sm font-bold tabular-nums" title={formatMetric(post.views)}>
        {formatCompactMetric(post.views)}<span className="ml-1 font-sans text-xs font-normal text-muted-foreground">วิว</span>
      </span>
    </div>
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-[22px] text-xs tabular-nums text-muted-foreground">
      <span className="inline-flex items-center gap-1"><Heart size={12} aria-hidden="true" /><span className="sr-only">ไลก์</span>{formatCompactMetric(post.likes)}</span>
      <span className="inline-flex items-center gap-1"><MessageCircle size={12} aria-hidden="true" /><span className="sr-only">คอมเมนต์</span>{formatCompactMetric(post.comments)}</span>
      {post.shares !== null && <span className="inline-flex items-center gap-1"><Share2 size={12} aria-hidden="true" /><span className="sr-only">แชร์</span>{formatCompactMetric(post.shares)}</span>}
      <span className="ml-auto">ER {percentMetric(post.engagement_rate)}</span>
    </div>
    {post.typical_ratio !== null && post.typical_ratio >= NOTABLE && <p className={`mt-1.5 flex items-center gap-1 pl-[22px] text-xs ${post.typical_ratio >= HIT ? "font-semibold text-warning" : "text-muted-foreground"}`}>
      {post.typical_ratio >= HIT && <Flame size={12} aria-hidden="true" />}{post.typical_ratio >= HIT && "ปัง "}วิว {post.typical_ratio.toLocaleString("en")} เท่าของปกติ
    </p>}
  </li>;
}

/** The clips of the chosen day, with every platform side by side. */
function DayDetail({ label, clips, followers, data, selected }: {
  label: string; clips: CalendarClip[]; followers: CalendarData["followers"]; data: CalendarData; selected: string[];
}) {
  // A platform counts as missing only from the date its own posts begin.
  const missing = (clip: CalendarClip) => [...new Set(data.accounts.filter(account => selected.includes(account.platform) && account.first_post_date !== null
    && account.first_post_date <= clip.date && !clip.posts.some(post => post.platform === account.platform)).map(account => account.platform))];
  const several = (platform: string) => data.accounts.filter(account => account.platform === platform).length > 1;
  const compared = clips.some(clip => clip.posts.some(post => (post.typical_ratio ?? 0) >= NOTABLE));
  const anyMissing = clips.some(clip => missing(clip).length > 0);
  return <section aria-labelledby="day-heading" className="min-w-0 self-start rounded-3xl border border-border bg-card p-5 sm:p-6">
    <h2 id="day-heading" className="text-lg font-semibold">{label}</h2>
    <p aria-live="polite" className="mt-1 text-sm text-muted-foreground">
      {clips.length ? `${clips.length} คลิป ยอดวิวรวม ${formatCompactMetric(sumKnown(clips.map(views)))}` : "ไม่มีคลิปที่เผยแพร่ในวันนี้"}
    </p>
    {followers.length > 0 && <ul className="mt-3 space-y-1 text-sm">
      {followers.map(item => <li key={item.account_id} className="flex items-center gap-2 text-muted-foreground">
        <PlatformIcon platform={item.platform} size={13} />ผู้ติดตามสุทธิ
        <span className={`font-semibold tabular-nums ${metricSign(item.change) > 0 ? "text-success" : metricSign(item.change) < 0 ? "text-destructive" : ""}`}>
          {metricSign(item.change) > 0 ? "+" : ""}{formatMetric(item.change)}</span>
      </li>)}
    </ul>}
    {clips.map(clip => {
      const absent = missing(clip);
      return <article key={clip.id} className="mt-5 border-t border-border pt-5">
        <div className="flex items-start gap-3">
          <Cover sources={clip.covers} className="h-24 w-[72px]" />
          <div className="min-w-0 flex-1">
            <ExpandableCaption key={clip.id} as="h3" text={clip.caption || "ไม่มีคำบรรยาย"} />
            <p className="mt-1.5 text-xs tabular-nums text-muted-foreground">ลง {time(clip.published_at)}{length(clip.duration_sec) && ` ยาว ${length(clip.duration_sec)}`}</p>
          </div>
        </div>
        <ul className="mt-2 divide-y divide-border">
          {clip.posts.map(post => <PostRow key={`${post.account_id}-${post.post_id}`} post={post} showHandle={several(post.platform)} />)}
        </ul>
        {absent.length > 0 && <p className="border-t border-border pt-3 text-xs text-muted-foreground">ไม่พบใน {absent.map(name).join(", ")}</p>}
      </article>;
    })}
    {clips.length > 0 && <p className="mt-5 border-t border-border pt-4 text-xs leading-5 text-muted-foreground">
      ตัวเลขเป็นยอดสะสมล่าสุดของแต่ละคลิป คลิปเก่ามีเวลาสะสมนานกว่า{compared && " “ปกติ” คือวิวค่ากลางของแพลตฟอร์มนั้นจากโพสต์ใน 90 วันก่อนหน้า"}{anyMissing && " “ไม่พบ” คือระบบยังไม่มีคลิปนี้จากแพลตฟอร์มนั้น อาจไม่ได้ลงหรือเก็บข้อมูลมาไม่ครบ"}
    </p>}
  </section>;
}

/** One clip inside a day: cover, time, views and where it was posted. Phones have room for the cover only. */
function CellClip({ clip }: { clip: CalendarClip }) {
  return <span className="flex w-full min-w-0 items-start gap-1.5">
    <Cover sources={clip.covers} className="h-11 w-full md:h-11 md:w-8 xl:h-12 xl:w-9" />
    <span className="hidden min-w-0 flex-1 md:block">
      <span className="block truncate font-display text-[11px] font-bold tabular-nums xl:text-xs">{formatCompactMetric(views(clip))}</span>
      <span className="flex items-center gap-1 text-[11px] leading-4 tabular-nums text-muted-foreground">{time(clip.published_at)}{isHit(clip) && <Flame size={11} aria-hidden="true" className="shrink-0 text-warning" />}</span>
      <span className="mt-1 flex gap-0.5">{clip.posts.map(post => <PlatformIcon key={`${post.account_id}-${post.post_id}`} platform={post.platform} size={9} />)}</span>
    </span>
  </span>;
}

/** The month in four facts. The month in progress is compared with the same dates of the month before. */
function MonthSummary({ data, byDate, previousDates, onPick }: {
  data: CalendarData; byDate: Map<string, CalendarClip[]>; previousDates: string[]; onPick: (day: number) => void;
}) {
  const { year, month, today } = data;
  const daysInMonth = new Date(year, month, 0).getDate();
  const current = today.startsWith(`${year}-${pad(month)}-`);
  const through = current ? Number(today.slice(8)) : daysInMonth;
  const clips = [...byDate.values()].flat();
  if (!clips.length) return null;

  const before = new Date(year, month - 2, 1);
  const beforeLast = Math.min(through, new Date(year, month - 1, 0).getDate());
  const beforeCount = previousDates.filter(date => !current || Number(date.slice(8)) <= beforeLast).length;
  const beforeLabel = `${current ? (beforeLast === 1 ? "1 " : `1–${beforeLast} `) : ""}${shortMonth(before.getFullYear(), before.getMonth() + 1)}`;
  const difference = clips.length - beforeCount;

  // Today is still open, so an empty today is not a gap yet.
  let gap = { length: 0, start: 0 }, run = 0;
  for (let value = 1; value <= (current ? through - 1 : through); value++) {
    run = byDate.has(`${year}-${pad(month)}-${pad(value)}`) ? 0 : run + 1;
    if (run > gap.length) gap = { length: run, start: value - run + 1 };
  }
  const best = clips.filter(clip => safeChartNumber(views(clip)) !== null).sort((a, b) => safeChartNumber(views(b))! - safeChartNumber(views(a))!)[0];
  const hits = clips.filter(isHit).length;
  const facts = [
    { label: "คลิปที่ลง", value: clips.length, note: beforeCount === 0 ? `${beforeLabel} ไม่มีคลิป` : difference === 0 ? `เท่ากับ ${beforeLabel}` : `${difference > 0 ? "มากกว่า" : "น้อยกว่า"} ${beforeLabel} ${Math.abs(difference)} คลิป` },
    { label: "วันที่ลง", value: byDate.size, note: `จาก ${through} วัน` },
    { label: "เว้นนานสุด", value: `${gap.length} วัน`, note: gap.length === 0 ? "ลงครบทุกวัน" : gap.length === 1 ? "ไม่เว้นติดกันเกินหนึ่งวัน" : `${gap.start}–${gap.start + gap.length - 1} ${shortMonth(year, month)}` },
  ];
  return <section aria-label="สรุปเดือน" className="grid grid-cols-3 gap-x-4 gap-y-4 mt-6 border-t border-border pt-5 lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.8fr)]">
    {facts.map(fact => <div key={fact.label} className="min-w-0">
      <p className="text-xs text-muted-foreground">{fact.label}</p>
      <p className="mt-0.5 font-display text-2xl font-bold tabular-nums">{fact.value}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{fact.note}</p>
    </div>)}
    {best && <button type="button" onClick={() => onPick(Number(best.date.slice(8)))}
      className="col-span-3 flex min-w-0 items-center gap-3 rounded-xl text-left transition-colors hover:bg-muted/60 lg:col-span-1">
      <Cover key={best.id} sources={best.covers} className="h-16 w-12" />
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-muted-foreground">วิวสูงสุดของเดือน{hits > 0 && ` (คลิปปัง ${hits})`}</span>
        <span className="mt-0.5 block truncate text-sm">{best.caption || "ไม่มีคำบรรยาย"}</span>
        <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground"><strong className="font-display text-sm text-foreground">{formatCompactMetric(views(best))}</strong> วิว วันที่ {Number(best.date.slice(8))}</span>
      </span>
    </button>}
  </section>;
}

/** The month's facts and the chosen day while a month loads. */
function MonthSummarySkeleton() {
  return <div aria-hidden="true" className="mt-6 grid grid-cols-3 gap-4 border-t border-border pt-5 lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.8fr)]">
    {[0, 1, 2].map(index => <div key={index} className="space-y-2"><Skeleton className="h-3 w-14" /><Skeleton className="h-7 w-12" /><Skeleton className="h-3 w-20 max-w-full" /></div>)}
    <div className="col-span-3 flex gap-3 lg:col-span-1"><Skeleton className="h-16 w-12 shrink-0" /><SkeletonText lines={2} className="flex-1 pt-2" /></div>
  </div>;
}
function DayDetailSkeleton({ label }: { label: string }) {
  return <section aria-label={label} className="min-w-0 self-start rounded-3xl border border-border bg-card p-5 sm:p-6">
    <h2 className="text-lg font-semibold">{label}</h2>
    <Skeleton className="mt-2.5 h-3.5 w-40" />
    <div className="mt-5 flex gap-3 border-t border-border pt-5"><Skeleton className="h-24 w-[72px] shrink-0" /><SkeletonText lines={3} className="flex-1 pt-1" /></div>
    <div className="mt-5 space-y-5">{[0, 1, 2].map(index => <Skeleton key={index} className="h-4 w-full" />)}</div>
  </section>;
}

type YearMetric = "views" | "clips";
type YearDay = { clips: number; views: ReturnType<typeof sumKnown> };

/** Each date of the year shaded by its clips or views. Views split the posting days into four equal groups, since a few
 *  very large days would otherwise leave every other day the same shade. */
function yearShades(days: Map<string, YearDay>, metric: YearMetric): (day: YearDay) => string | null {
  if (metric === "clips") return day => HEAT[Math.min(day.clips, HEAT.length) - 1];
  const values = [...days.values()].map(day => safeChartNumber(day.views)).filter(value => value !== null).sort((a, b) => a - b);
  const limits = [0.25, 0.5, 0.75].map(share => values[Math.floor(values.length * share)]);
  return day => { const value = safeChartNumber(day.views); return value === null ? null : HEAT[limits.filter(limit => value >= limit).length]; };
}

type Loaded = { key: string; data: CalendarData | null };

const onSelected = (clip: ClipViews, selected: string[]) => selected.some(platform => platform in clip.views);

export function CalendarView({ today }: { today: string }) {
  const channel = useChannel();
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  const [mode, setMode] = useState<"month" | "year">("month");
  const [year, setYear] = useState(todayYear);
  const [month, setMonth] = useState(todayMonth);
  const [chosenDay, setChosenDay] = useState(todayDay);
  const [yearMetric, setYearMetric] = useState<YearMetric>("views");
  const [platforms, setPlatforms] = useState<string[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const key = `${channel}-${year}-${month}-${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    getCalendar(year, month, channel, controller.signal)
      .then(data => setLoaded({ key, data }))
      .catch(() => { if (!controller.signal.aborted) setLoaded({ key, data: null }); });
    return () => controller.abort();
  }, [key, year, month, channel]);
  const loading = loaded?.key !== key;
  const data = loading ? null : loaded.data;
  const failed = !loading && data === null;

  // The filter keeps its place while another month loads.
  const accounts = loaded?.data?.accounts;
  const available = useMemo(() => PLATFORM_ORDER.filter(platform => !accounts || accounts.some(account => account.platform === platform)), [accounts]);
  const selected = useMemo(() => {
    const chosen = available.filter(platform => !platforms || platforms.includes(platform));
    return chosen.length ? chosen : [...available];
  }, [available, platforms]);

  const byDate = useMemo(() => {
    const groups = new Map<string, CalendarClip[]>();
    for (const clip of data?.clips ?? []) {
      const posts = clip.posts.filter(post => selected.includes(post.platform as typeof selected[number]));
      if (posts.length) groups.set(clip.date, [...groups.get(clip.date) ?? [], { ...clip, posts }]);
    }
    return groups;
  }, [data, selected]);
  const yearDays = useMemo(() => {
    const days = new Map<string, YearDay>();
    for (const clip of (data?.yearClips ?? []).filter(clip => onSelected(clip, selected))) {
      const day = days.get(clip.date);
      days.set(clip.date, { clips: (day?.clips ?? 0) + 1, views: sumKnown([day?.views ?? null, ...selected.map(platform => clip.views[platform] ?? null)]) });
    }
    return days;
  }, [data, selected]);
  const shade = useMemo(() => yearShades(yearDays, yearMetric), [yearDays, yearMetric]);

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const day = Math.min(chosenDay, daysInMonth);
  const dateOf = (value: number, of = month) => `${year}-${pad(of)}-${pad(value)}`;
  const monthLabel = `${MONTHS[month - 1]} ${year + 543}`;
  const yearCount = [...yearDays.values()].reduce((sum, item) => sum + item.clips, 0);

  const step = (direction: number) => {
    if (mode === "year") { setYear(value => value + direction); return; }
    const next = new Date(year, month - 1 + direction, 1);
    setYear(next.getFullYear());
    setMonth(next.getMonth() + 1);
  };
  const unit = mode === "year" ? "ปี" : "เดือน";

  return <div className="flex min-w-0 flex-1 flex-col">
    <Topbar rightContent={<PlatformFilter rightFrom="sm" available={[...available]} selected={selected} onChange={setPlatforms} />}>
      {/* Full width on phones keeps the filter on its own row, where its menu fits the screen. */}
      <h1 className="page-title max-sm:w-[calc(100vw-2rem)]">Calendar</h1>
    </Topbar>
    <main id="main-content" tabIndex={-1} className={`grid flex-1 content-start gap-6 px-4 py-7 pb-24 sm:px-6 lg:px-10 lg:pb-8 ${mode === "month" ? "min-[1400px]:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
      <section aria-label="ปฏิทินคลิป" className="min-w-0 self-start rounded-3xl border border-border bg-card p-3 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-2 text-lg font-semibold">{mode === "year" ? year + 543 : monthLabel}</h2>
            <button type="button" aria-label={`${unit}ก่อนหน้า`} onClick={() => step(-1)} className="calendar-control"><ChevronLeft size={18} /></button>
            <button type="button" aria-label={`${unit}ถัดไป`} onClick={() => step(1)} className="calendar-control"><ChevronRight size={18} /></button>
            <button type="button" onClick={() => { setYear(todayYear); setMonth(todayMonth); setChosenDay(todayDay); }} className="calendar-control px-3">วันนี้</button>
          </div>
          <div role="group" aria-label="มุมมองปฏิทิน" className="flex rounded-full border border-border p-0.5">
            {(["month", "year"] as const).map(value => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}
              className="honey-tab">{value === "month" ? "เดือน" : "ปี"}</button>)}
          </div>
        </div>
        <div role="status" className="min-h-9 pt-3 text-sm text-muted-foreground">
          {loading ? "กำลังโหลดปฏิทิน…" : failed ? "" : mode === "month" ? byDate.size ? "เลือกวันเพื่อดูคลิป (เวลาไทย)" : "ไม่มีคลิปในเดือนนี้" : `${yearCount} คลิป ใน ${yearDays.size} วัน (เวลาไทย)`}
        </div>
        {failed && <div className="py-3"><LoadError message="โหลดปฏิทินไม่สำเร็จ กรุณาลองใหม่" onRetry={() => setAttempt(value => value + 1)} /></div>}
        <div aria-busy={loading} inert={!data} className={failed ? "opacity-40" : ""}>
          {mode === "year" ? <><div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pt-2">
            <div role="group" aria-label="ไล่สีตาม" className="flex rounded-full border border-border p-0.5">
              {([["views", "ยอดวิว"], ["clips", "จำนวนคลิป"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={yearMetric === value} onClick={() => setYearMetric(value)}
                className="honey-tab">{label}</button>)}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="h-4 w-5 rounded bg-secondary/50" aria-hidden="true" /><span className="mr-3">ไม่ได้ลง</span>
              {yearMetric === "views" && [...yearDays.values()].some(item => !shade(item)) && <><span className="h-4 w-5 rounded border border-heat-1" aria-hidden="true" /><span className="mr-3">ไม่มียอดวิว</span></>}
              <span className="inline-flex items-center gap-1.5"><span>{yearMetric === "views" ? "วิวน้อย" : "1"}</span>
              {HEAT.map(color => <span key={color} aria-hidden="true" className="h-4 w-5 rounded" style={{ background: color }} />)}
              <span>{yearMetric === "views" ? "วิวมาก" : "4 คลิปขึ้นไป"}</span></span>
            </div>
          </div>
          <div className="grid gap-3 pt-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {MONTHS.map((label, index) => {
              const days = Array.from({ length: new Date(year, index + 1, 0).getDate() }, (_, offset) => yearDays.get(dateOf(offset + 1, index + 1)));
              const count = data ? `${days.reduce((sum, value) => sum + (value?.clips ?? 0), 0)} คลิป` : "—";
              return <button key={label} type="button" aria-label={`เปิด ${label} ${year + 543} ${count}`} onClick={() => { setMonth(index + 1); setMode("month"); }}
                className="flex flex-col rounded-xl p-4 text-left transition-colors hover:bg-muted/60">
                <span className="flex justify-between gap-3 text-sm"><span className="font-medium">{label}</span>{loading ? <Skeleton className="h-4 w-12" /> : <span className="text-muted-foreground">{count}</span>}</span>
                <span aria-hidden="true" className={`${loading ? "motion-safe:animate-pulse" : ""} mt-3 grid w-full grid-cols-7 gap-1`}>
                  {WEEKDAYS.map(weekday => <span key={weekday} className="pb-0.5 text-center text-[11px] text-muted-foreground">{weekday}</span>)}
                  {Array.from({ length: new Date(year, index, 1).getDay() }, (_, blank) => <span key={`blank-${blank}`} />)}
                  {days.map((value, offset) => {
                    const date = dateOf(offset + 1, index + 1);
                    const color = value ? shade(value) : null;
                    const state = value ? `${value.clips} คลิป ${formatCompactMetric(value.views)} วิว` : date > today ? "ยังไม่ถึง" : "ไม่ได้ลง";
                    return <span key={date} title={`${offset + 1} ${label}${date === today ? " (วันนี้)" : ""}: ${state}`} style={color ? { background: color, borderColor: color } : undefined}
                      className={`h-7 rounded-md ${value ? "border border-heat-1" : date > today ? "bg-secondary/20" : "bg-secondary/50"} ${date === today ? "ring-[1.5px] ring-honey" : ""}`} />;
                  })}
                </span>
              </button>;
            })}
          </div>
          {yearMetric === "views" && <p className="px-4 pt-3 text-xs leading-5 text-muted-foreground">แบ่งวันที่ลงคลิปในปีนี้เป็น 4 กลุ่มเท่า ๆ กันตามยอดวิวสะสมล่าสุด คลิปเก่ามีเวลาสะสมนานกว่า</p>}
          </> : <>
            <div className="grid grid-cols-7 pt-4 pb-2 text-center text-xs text-muted-foreground">{WEEKDAYS.map(label => <span key={label}>{label}</span>)}</div>
            <div className="grid grid-cols-7 overflow-hidden rounded-lg border border-border">
              {Array.from({ length: Math.ceil((firstWeekday + daysInMonth) / 7) * 7 }, (_, index) => {
                const cell = index - firstWeekday + 1;
                if (cell < 1 || cell > daysInMonth) return <div key={index} aria-hidden="true" className="calendar-day bg-muted/40" />;
                const clips = byDate.get(dateOf(cell)) ?? [];
                const isToday = dateOf(cell) === today;
                const summary = !data ? "" : clips.length ? ` ${clips.length} คลิป ${formatCompactMetric(sumKnown(clips.map(views)))} วิว${clips.some(isHit) ? " มีคลิปปัง" : ""}` : " ไม่มีคลิป";
                return <button key={index} type="button" aria-label={`${cell} ${monthLabel}${isToday ? " วันนี้" : ""}${summary}`} aria-pressed={cell === day} onClick={() => setChosenDay(cell)}
                  className={`calendar-day min-w-0 gap-2 text-left transition-colors ${cell === day ? "relative bg-muted before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-honey" : "hover:bg-muted/60"}`}>
                  <span className="flex w-full items-baseline justify-between gap-1">
                    <span className={`text-sm tabular-nums ${isToday ? "-my-1 inline-flex h-7 w-7 items-center justify-center rounded-full border border-honey font-semibold" : ""}`}>{cell}</span>
                    <span className="flex items-center gap-0.5 md:hidden">{clips.some(isHit) && <Flame size={11} aria-hidden="true" className="text-warning" />}
                      {clips.length > 1 && <span className="text-[11px] tabular-nums text-muted-foreground">×{clips.length}</span>}</span>
                  </span>
                  {loading && dateOf(cell) <= today && <span className="flex w-full items-start gap-1.5"><Skeleton className="h-11 w-full md:w-8 xl:h-12 xl:w-9" /><SkeletonText lines={2} className="hidden flex-1 pt-1 md:block" /></span>}
                  {clips.slice(0, CLIPS_IN_CELL).map((clip, position) => <span key={clip.id} className={`w-full min-w-0 ${position > 0 ? "hidden md:block" : "block"}`}><CellClip clip={clip} /></span>)}
                  {clips.length > CLIPS_IN_CELL && <span className="hidden text-[11px] text-muted-foreground md:block">อีก {clips.length - CLIPS_IN_CELL} คลิป</span>}
                </button>;
              })}
            </div>
          </>}
        </div>
        {mode === "month" && loading && <MonthSummarySkeleton />}
        {mode === "month" && data && <MonthSummary data={data} byDate={byDate} onPick={setChosenDay}
          previousDates={data.previousClips.filter(clip => onSelected(clip, selected)).map(clip => clip.date)} />}
      </section>
      {mode === "month" && loading && <DayDetailSkeleton label={`${day} ${monthLabel}`} />}
      {mode === "month" && data && <DayDetail key={dateOf(day)} label={`${day} ${monthLabel}`} clips={byDate.get(dateOf(day)) ?? []} data={data} selected={selected}
        followers={data.followers.filter(item => item.date === dateOf(day) && (selected as string[]).includes(item.platform))} />}
    </main>
  </div>;
}
