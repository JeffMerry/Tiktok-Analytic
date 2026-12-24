"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { Cover } from "@/components/cover";
import { LoadError } from "@/components/load-error";
import { PlatformFilter } from "@/components/platform-filter";
import { PlatformIcon } from "@/components/platform-icon";
import { Skeleton, SkeletonText } from "@/components/skeleton";
import { useChannel } from "@/components/channel-switch";
import { Topbar } from "@/components/topbar";
import { type ClipBrief, type Dimension, getInsights, type InsightClip, type InsightGroup, type InsightsData, type RecentClip, type Spread } from "@/lib/insights";
import { formatCompactMetric } from "@/lib/metrics";
import { PLATFORM_LABELS, PLATFORM_ORDER } from "@/lib/platforms";

const LENGTHS: Record<string, string> = { "under-60": "ไม่ถึง 1 นาที", "60-89": "1–1.5 นาที", "90-119": "1.5–2 นาที", "120-179": "2–3 นาที", "180-up": "3 นาทีขึ้นไป" };
const WEEKDAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const HOURS: Record<string, string> = { "00-12": "ก่อน 12:00", "12-15": "12:00–15:00", "15-18": "15:00–18:00", "18-21": "18:00–21:00", "21-24": "หลัง 21:00" };
const groupLabel = (dimension: Dimension, key: string) =>
  dimension === "length" ? LENGTHS[key] : dimension === "weekday" ? WEEKDAYS[Number(key)] : dimension === "hour" ? HOURS[key] : key;
const subject = (dimension: Dimension, key: string) => {
  const label = groupLabel(dimension, key);
  return dimension === "length" ? `คลิปยาว ${label}` : dimension === "weekday" ? `คลิปที่ลงวัน${label}` : dimension === "hour" ? `คลิปที่ลงช่วง ${label}` : label;
};
const name = (platform: string) => PLATFORM_LABELS[platform] ?? platform;
const times = (value: number | null) => value === null ? "—" : value.toFixed(1);
const date = (value: string) => new Date(value).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" });
const SIGNALS = { strong: "ต่างชัด", some: "มีแนวโน้ม" };

function Takeaways({ data }: { data: InsightsData }) {
  const items = data.takeaways.flatMap(({ dimension, key }) => {
    const group = data.groups[dimension].find(item => item.key === key);
    return group ? [{ dimension, group, better: (group.ratio ?? 0) > (group.rest ?? 0) }] : [];
  }).sort((a, b) => Number(b.better) - Number(a.better)); // What works comes before what does not.
  return <section aria-labelledby="takeaways">
    <h2 id="takeaways" className="text-2xl font-semibold tracking-tight">{items.length ? "คลิปแบบไหนได้ผล" : "ยังไม่มีคลิปแบบไหนที่ต่างจากแบบอื่นชัดเจน"}</h2>
    <p className="mt-1 text-sm text-muted-foreground">จาก {data.clips.toLocaleString("en")} คลิป ที่ลง {date(data.from)} – {date(data.to)}</p>
    {items.length > 0 && <ul className="mt-5 grid overflow-hidden rounded-3xl border border-border bg-card max-lg:divide-y lg:auto-cols-fr lg:grid-flow-col lg:divide-x divide-border">
      {items.map(({ dimension, group, better }) => <li key={`${dimension}-${group.key}`} className="min-w-0 p-5 sm:p-6">
        <p className={`flex items-center gap-1 text-xs font-medium ${better ? "text-chart-2" : "text-destructive"}`}>
          {better ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />}{better ? "ได้ผลดี" : "ได้ผลน้อย"}</p>
        <p className="mt-1 break-words font-semibold">{subject(dimension, group.key)}</p>
        <p className="mt-2 flex items-baseline gap-2"><span className="font-display text-4xl font-bold tabular-nums tracking-tight">{times(group.ratio)}</span><span className="text-sm">เท่าของวิวปกติ</span></p>
        <p className="mt-2 text-sm text-muted-foreground">คลิปที่เหลือได้ {times(group.rest)} เท่า คิดจาก {group.clips} คลิป</p>
      </li>)}
    </ul>}
    <details className="group mt-3 text-sm text-muted-foreground">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 hover:text-foreground [&::-webkit-details-marker]:hidden">ตัวเลขนี้คิดอย่างไร<ChevronDown size={15} aria-hidden="true" className="transition-transform group-open:rotate-180" /></summary>
      <ul className="max-w-[70ch] list-disc space-y-1.5 pb-2 pl-5 leading-6">
        <li>“วิวปกติ” คือค่ากลางของคลิปในบัญชีเดียวกันที่ลงห่างกันไม่เกิน 60 วัน คลิปที่ได้ 2 เท่าคือได้วิวเป็นสองเท่าของค่านั้น</li>
        <li>ใช้ค่ากลางของกลุ่ม คลิปไวรัลคลิปเดียวจึงไม่ดึงทั้งกลุ่มขึ้น คลิปที่ลงหลายแพลตฟอร์มนับเป็นคลิปเดียว</li>
        <li>นอกจากส่วนคลิปใหม่ หน้านี้ไม่นับคลิปที่ลงไม่ถึง 7 วัน เพราะวิวยังไม่นิ่ง และไม่ตัดสินกลุ่มที่มีไม่ถึง 10 คลิป</li>
        <li>ตัวเลขบอกว่าสองอย่างเกิดด้วยกัน ไม่ได้พิสูจน์ว่าเป็นสาเหตุ และข้อมูลไม่บอกว่าคลิปไหนยิงโฆษณา</li>
      </ul>
    </details>
  </section>;
}

/** The clip on each platform it can be opened on. */
function ClipLinks({ clip }: { clip: ClipBrief }) {
  return <p className="-ml-1.5 flex">{clip.links.filter(link => link.url).map(link => <a key={link.platform} href={link.url!} target="_blank" rel="noopener noreferrer"
    aria-label={`เปิดคลิปใน ${name(link.platform)}`} className="inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-muted"><PlatformIcon platform={link.platform} size={14} /></a>)}</p>;
}

/** From FAST a new clip runs ahead of the usual one of its age, below SLOW it lags. */
const FAST = 1.5, SLOW = 0.7;
const age = (hours: number) => hours < 24 ? `${hours} ชั่วโมง` : `${Math.floor(hours / 24)} วัน`;

function RecentClips({ clips, selected }: { clips: RecentClip[]; selected: string[] }) {
  const comparable = (platform: string) => clips.some(clip => clip.posts.some(post => post.platform === platform && post.comparable));
  const waiting = selected.filter(platform => !comparable(platform)).map(name).join(", ");
  const rows = clips.map(clip => ({ clip, posts: clip.posts.filter(post => comparable(post.platform)) })).filter(row => row.posts.length);
  return <section aria-labelledby="recent-title" className="rounded-3xl border border-border bg-card p-4 sm:p-6">
    <h2 id="recent-title" className="text-lg font-semibold">คลิปใหม่ 14 วันล่าสุด</h2>
    <p className="mt-1 text-sm text-muted-foreground">เทียบกับคลิปก่อน ๆ ของบัญชีเดียวกันเมื่ออายุเท่ากัน</p>
    {clips.length === 0 ? <p className="mt-5 text-sm">ไม่มีคลิปใหม่ในช่วงนี้</p> : <ul className="mt-3 divide-y divide-border">
      {rows.map(({ clip, posts }) => <li key={clip.id} className="grid gap-x-6 gap-y-3 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:items-center">
        <div className="flex min-w-0 gap-3">
          <Cover key={clip.id} sources={clip.covers} className="h-16 w-12" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{clip.caption || "ไม่มีคำบรรยาย"}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">ลง {date(clip.published_at)}</p>
            <ClipLinks clip={clip} />
          </div>
        </div>
        <ul className="space-y-3">{posts.map(post => <li key={post.platform} className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)]">
          <div><p className="flex items-center gap-1.5 text-xs text-muted-foreground"><PlatformIcon platform={post.platform} size={12} />{post.hours === null ? "ยังไม่ได้วัด" : `เมื่ออายุ ${age(post.hours)}`}</p>
            <p className="mt-0.5 text-sm tabular-nums"><strong className="font-display">{formatCompactMetric(post.views)}</strong> วิว</p></div>
          {post.ratio === null ? <p className="self-end text-sm text-muted-foreground">เพิ่งลง รอดูก่อน</p> : <div>
            <p className={`text-xs font-medium ${post.ratio >= FAST ? "text-chart-2" : post.ratio < SLOW ? "text-destructive" : "text-muted-foreground"}`}>{post.ratio >= FAST ? "มาแรง" : post.ratio < SLOW ? "ช้ากว่าปกติ" : "ตามปกติ"}</p>
            <p className="mt-0.5 text-sm tabular-nums"><strong className="font-display">{times(post.ratio)}</strong> เท่า</p></div>}
          {post.forecast && <div className="max-sm:col-span-2"><p className="text-xs text-muted-foreground">คาดเมื่อครบ 14 วัน</p>
            <p className="mt-0.5 text-sm tabular-nums">ราว <strong className="font-display">{formatCompactMetric(post.forecast.middle)}</strong> <span className="text-muted-foreground">({formatCompactMetric(post.forecast.low)}–{formatCompactMetric(post.forecast.high)})</span></p></div>}
        </li>)}</ul>
      </li>)}
    </ul>}
    <div className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
      {clips.length > 0 && waiting && <p>{waiting} ยังเทียบไม่ได้ ต้องเก็บยอดรายวันให้ครบ 20 คลิปก่อน</p>}
      {rows.length > 0 && <p>เริ่มคาดเมื่อคลิปอายุ 2 วัน ลองย้อนหลังกับคลิป TikTok แล้ว ยอดจริงอยู่ในช่วงในวงเล็บราว 8 ใน 10 คลิป</p>}
    </div>
  </section>;
}

function SpreadCard({ spread, selected }: { spread: Spread; selected: string[] }) {
  const most = Object.entries(spread.aloneOn).sort((a, b) => b[1] - a[1]);
  const share = (value: number) => `${Math.round(value / spread.compared * 100)}%`;
  return <section aria-labelledby="spread-title" className="rounded-3xl border border-border bg-card p-4 sm:p-6">
    <h2 id="spread-title" className="text-lg font-semibold">คลิปเดียวกัน ดังไม่เท่ากัน</h2>
    {selected.length < 2 ? <p className="mt-1 text-sm text-muted-foreground">เลือกอย่างน้อย 2 แพลตฟอร์มเพื่อเทียบ</p>
      : spread.compared === 0 ? <p className="mt-1 text-sm text-muted-foreground">ยังไม่มีคลิปที่เทียบข้ามแพลตฟอร์มได้</p> : <>
        <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">จาก {spread.compared} คลิปที่ลงตั้งแต่ 2 แพลตฟอร์ม “ดัง” คือได้วิวตั้งแต่ 2 เท่าของปกติในแพลตฟอร์มนั้น</p>
        <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-4">
          {([["ดังทุกที่ที่ลง", spread.everywhere], ["ดังหลายที่ แต่ไม่ทุกที่", spread.some], ["ดังที่เดียว", spread.alone], ["ไม่ดังสักที่", spread.compared - spread.everywhere - spread.some - spread.alone]] as const).map(([label, value]) => <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 tabular-nums"><strong className="font-display text-xl">{value}</strong> <span className="text-sm text-muted-foreground">คลิป ({share(value)})</span></dd></div>)}
        </dl>
        {spread.clips.length > 0 && <>
          <h3 className="mt-6 text-sm font-semibold">ดังที่เดียวชัดที่สุด</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">ลองดูปก คำบรรยาย หรือเวลาที่ลงของแพลตฟอร์มที่เงียบ คลิปดังที่เดียวแยกเป็น {most.map(([platform, value]) => `${name(platform)} ${value}`).join(", ")}</p>
          <ul className="mt-2 grid gap-x-8 lg:grid-cols-2">{spread.clips.map(clip => <li key={clip.id} className="flex min-w-0 gap-3 border-b border-border py-3">
            <Cover key={clip.id} sources={clip.covers} className="h-14 w-[42px]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm">{clip.caption || "ไม่มีคำบรรยาย"}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">ลง {date(clip.published_at)}</p>
              <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">{PLATFORM_ORDER.filter(platform => platform in clip.ratios).map(platform => {
                const url = clip.links.find(link => link.platform === platform)?.url, value = clip.ratios[platform];
                const figure = <><PlatformIcon platform={platform} size={13} /><span className="sr-only">{name(platform)}</span><span className={value >= 2 ? "font-semibold" : "text-muted-foreground"}>{times(value)} เท่า</span></>;
                return <li key={platform} className="text-xs tabular-nums">{url
                  ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-7 items-center gap-1.5 underline-offset-4 hover:underline">{figure}</a>
                  : <span className="inline-flex min-h-7 items-center gap-1.5">{figure}</span>}</li>;
              })}</ul>
            </div>
          </li>)}</ul>
        </>}
      </>}
  </section>;
}

function ClipRow({ clip }: { clip: InsightClip }) {
  return <li className="flex gap-3 py-2.5">
    <Cover key={clip.id} sources={clip.covers} className="h-14 w-[42px]" />
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm">{clip.caption || "ไม่มีคำบรรยาย"}</p>
      <p className="mt-0.5 text-xs tabular-nums text-muted-foreground"><span className="font-semibold text-foreground">{times(clip.ratio)} เท่า</span> {formatCompactMetric(clip.views)} วิว {date(clip.published_at)}</p>
      <ClipLinks clip={clip} />
    </div>
  </li>;
}

/** One kind of split as bars against the usual level; a row opens to its best clips. */
function Breakdown({ title, note, dimension, data }: { title: string; note: string; dimension: Dimension; data: InsightsData }) {
  const [open, setOpen] = useState<string | null>(null);
  const groups = data.groups[dimension].filter(group => group.clips > 0);
  // Groups too small to judge do not stretch the scale either.
  const scale = Math.max(2, ...groups.filter(group => group.enough).map(group => group.ratio ?? 0)) * 1.05;
  const at = (value: number) => `${Math.min(value / scale, 1) * 100}%`;
  return <section aria-labelledby={`${dimension}-title`} className="min-w-0 self-start rounded-3xl border border-border bg-card p-4 sm:p-6">
    <h2 id={`${dimension}-title`} className="text-lg font-semibold">{title}</h2>
    <p className="mt-1 text-sm text-muted-foreground">{note}</p>
    {groups.length === 0 ? <p className="mt-5 text-sm text-muted-foreground">ยังมีคลิปไม่พอให้เทียบ</p> : <ul className="mt-4">
      {groups.map(group => <Row key={group.key} group={group} label={groupLabel(dimension, group.key)} at={at} open={open === group.key} onToggle={() => setOpen(value => value === group.key ? null : group.key)}
        clips={open === group.key ? group.top.flatMap(id => data.listed.find(clip => clip.id === id) ?? []) : []} id={`${dimension}-${group.key.replace(/[^\p{L}\p{M}\p{N}-]/gu, "")}`} />)}
    </ul>}
    <p aria-hidden="true" className="mt-2 flex items-center gap-2 px-2 text-xs text-muted-foreground"><span className="h-3.5 border-l border-dashed border-foreground/60" />เส้นประคือวิวปกติ (1 เท่า)</p>
  </section>;
}

function Row({ group, label, at, open, onToggle, clips, id }: {
  group: InsightGroup; label: string; at: (value: number) => string; open: boolean; onToggle: () => void; clips: InsightClip[]; id: string;
}) {
  const ratio = group.ratio ?? 0;
  return <li>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
      className={`w-full rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-muted/60 ${open ? "bg-muted" : ""}`}>
      <span className="flex items-baseline justify-between gap-3 text-sm">
        <span className={`min-w-0 break-words ${group.enough ? "font-medium" : "text-muted-foreground"}`}>{label}
          {group.also.length > 0 && <span className="font-normal text-muted-foreground" title={group.also.join(" ")}> และอีก {group.also.length} แท็ก</span>}</span>
        <span className={`flex shrink-0 items-center gap-1.5 tabular-nums ${group.enough ? "" : "text-muted-foreground"}`}>
          <span><strong className="font-display font-bold">{times(group.ratio)}</strong> เท่า</span>
          <ChevronDown size={15} aria-hidden="true" className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </span>
      <span aria-hidden="true" className="relative mt-2 block h-2.5">
        <span className={`absolute inset-y-0 left-0 rounded-r ${!group.enough ? "bg-secondary" : group.signal ? "bg-[var(--heat-3)]" : "bg-[var(--heat-1)]"}`} style={{ width: at(ratio) }} />
        <span className="absolute -inset-y-1 border-l border-dashed border-foreground/60" style={{ left: at(1) }} />
      </span>
      <span className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>{group.clips} คลิป</span>
        {group.enough ? <span>ได้ 2 เท่าขึ้นไป {group.doubled}%</span> : <span>คลิปน้อยไป ยังสรุปไม่ได้</span>}
        {group.signal && <span className="font-medium text-foreground">{SIGNALS[group.signal]}</span>}
      </span>
    </button>
    <div id={id} hidden={!open} className="px-2 pb-3 pt-2">
      <p className="text-xs text-muted-foreground">คลิปที่ได้ผลดีที่สุดในกลุ่มนี้</p>
      <ul className="divide-y divide-border">{clips.map(clip => <ClipRow key={clip.id} clip={clip} />)}</ul>
    </div>
  </li>;
}

/** Says outright when a split shows nothing, so the longest bar is not read as advice. */
const finding = (groups: InsightGroup[], found: string, none: string) => groups.some(group => group.signal) ? found : none;

/** The page while the clips are analysed: three findings, the new clips, then two breakdowns. */
function InsightsSkeleton() {
  return <div className="space-y-8">
    <div><Skeleton className="h-8 w-56" /><Skeleton className="mt-3 h-3.5 w-72 max-w-full" />
      <div className="mt-5 grid overflow-hidden rounded-3xl border border-border bg-card max-lg:divide-y lg:grid-cols-3 lg:divide-x divide-border">
        {[0, 1, 2].map(index => <div key={index} className="space-y-3 p-5 sm:p-6"><Skeleton className="h-3 w-14" /><Skeleton className="h-4 w-36" /><Skeleton className="h-9 w-40" /><Skeleton className="h-3.5 w-52 max-w-full" /></div>)}
      </div></div>
    <div className="rounded-3xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-5 w-44" /><Skeleton className="mt-3 h-3.5 w-64 max-w-full" />
      <div className="mt-3 divide-y divide-border">{[0, 1, 2, 3].map(index => <div key={index} className="flex gap-3 py-4"><Skeleton className="h-16 w-12 shrink-0" /><SkeletonText lines={2} className="max-w-sm flex-1 pt-1" /><Skeleton className="ml-auto h-9 w-2/5 max-lg:hidden" /></div>)}</div></div>
    <div className="grid gap-6 xl:grid-cols-2">{[0, 1].map(card => <div key={card} className="space-y-6 rounded-3xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-5 w-28" />
      {[90, 55, 75, 40].map(width => <div key={width} className="space-y-2.5"><div className="flex justify-between"><Skeleton className="h-4 w-28" /><Skeleton className="h-4 w-14" /></div><span className="block" style={{ width: `${width}%` }}><Skeleton className="h-2" /></span></div>)}</div>)}</div>
  </div>;
}

export function InsightsView() {
  const channel = useChannel();
  const [platforms, setPlatforms] = useState<string[] | null>(null);
  // Another channel may lack the chosen platforms.
  const [filteredFor, setFilteredFor] = useState(channel);
  if (filteredFor !== channel) { setFilteredFor(channel); setPlatforms(null); }
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<InsightsData | null>(null);
  const [settled, setSettled] = useState<{ key: string; failed: boolean } | null>(null);
  const key = `${channel}-${platforms?.join(",") ?? "all"}-${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    getInsights(platforms, channel, controller.signal)
      .then(next => { setData(next); setSettled({ key, failed: false }); })
      .catch(() => { if (!controller.signal.aborted) setSettled({ key, failed: true }); });
    return () => controller.abort();
  }, [key, platforms, channel]);
  const loading = settled?.key !== key, failed = !loading && settled.failed;
  const available = useMemo(() => PLATFORM_ORDER.filter(platform => !data || data.available.includes(platform)), [data]);
  const selected = available.filter(platform => !platforms || platforms.includes(platform));
  // The figures on screen follow the last answer, not a choice that is still loading.
  const shown = data ? data.platforms : [];

  return <div className="flex min-w-0 flex-1 flex-col">
    <Topbar rightContent={<PlatformFilter rightFrom="sm" available={[...available]} selected={selected} onChange={next => setPlatforms(next.length === available.length ? null : next)} />}>
      <h1 className="page-title max-sm:w-[calc(100vw-2rem)]">Analytics</h1>
    </Topbar>
    <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-7 pb-24 sm:px-6 lg:px-10 lg:pb-8">
      <p role="status" className="sr-only">{loading ? "กำลังวิเคราะห์คลิป…" : ""}</p>
      {loading && !data && <InsightsSkeleton />}
      {failed && <div className="mb-6"><LoadError message="โหลดผลวิเคราะห์ไม่สำเร็จ กรุณาลองใหม่" onRetry={() => setAttempt(value => value + 1)} /></div>}
      {/* After a failure the figures still on screen belong to the previous choice of platforms. */}
      {data && !failed && (data.clips === 0 ? <p className="text-sm text-muted-foreground">ยังมีคลิปไม่พอให้วิเคราะห์ในแพลตฟอร์มที่เลือก</p> : <div aria-busy={loading} inert={loading} className={`space-y-8 transition-opacity ${loading ? "opacity-40" : ""}`}>
        <Takeaways data={data} />
        <RecentClips clips={data.recent} selected={shown} />
        <div className="grid gap-6 xl:grid-cols-2">
          <Breakdown dimension="length" data={data} title="ความยาวคลิป" note={finding(data.groups.length, "กดแต่ละแถวเพื่อดูคลิปที่ได้ผลดีที่สุด", "ความยาวยังไม่ทำให้วิวต่างกันชัด")} />
          <Breakdown dimension="series" data={data} title="ซีรีส์" note="แบ่งตามแฮชแท็กที่ใช้ตั้งแต่ 10 คลิปขึ้นไป คลิปหนึ่งอยู่ได้หลายซีรีส์" />
          <div className="min-w-0 xl:col-span-2"><SpreadCard spread={data.spread} selected={shown} /></div>
          <Breakdown dimension="weekday" data={data} title="วันที่ลง" note={finding(data.groups.weekday, "มีบางวันที่ต่างจากวันอื่น", "ยังไม่เห็นวันที่ต่างจากวันอื่นชัด")} />
          <Breakdown dimension="hour" data={data} title="เวลาที่ลง" note={finding(data.groups.hour, "มีบางช่วงที่ต่างจากช่วงอื่น (เวลาไทย)", "ยังไม่เห็นช่วงเวลาที่ต่างจากช่วงอื่นชัด (เวลาไทย)")} />
        </div>
      </div>)}
    </main>
  </div>;
}
