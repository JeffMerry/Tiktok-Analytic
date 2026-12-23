"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowUpRight, BadgeCheck, ChevronDown, TriangleAlert } from "lucide-react";
import { ExpandableCaption } from "@/components/expandable-caption";
import { ChartTooltipCard, PlatformIcon, PlatformLegend } from "@/components/platform-icon";
import { PlatformsGrowthChart, PostCover } from "@/components/platforms-growth-chart";
import { type Metric, formatCompactMetric, formatMetric, metricRatio, metricSign, percentMetric, safeChartNumber } from "@/lib/metrics";
import {
  type AccountOverview, type Overview, PLATFORM_COLORS, PLATFORM_LABELS, PLATFORM_ORDER, DEFAULT_PLATFORM, percentChange, profileUrl, sumKnown,
} from "@/lib/platforms";

type PostKey = "likes" | "comments" | "shares";
type MetricKey = "followers" | "views" | PostKey;
const METRICS: { key: MetricKey; label: string; chart: string; daily: string }[] = [
  { key: "followers", label: "ผู้ติดตาม", chart: "ผู้ติดตามเพิ่มสุทธิรายวัน", daily: "เทียบกับวันก่อนหน้าที่มีการบันทึก" },
  { key: "views", label: "ยอดวิวที่ได้", chart: "ยอดวิวที่ได้รายวัน", daily: "ยอดที่เพิ่มขึ้นของทุกโพสต์ นับในวันที่ระบบวัดได้" },
  { key: "likes", label: "ไลก์", chart: "ไลก์รายวัน", daily: "รวมตามวันที่เผยแพร่โพสต์ จากสถิติล่าสุดของแต่ละโพสต์" },
  { key: "comments", label: "คอมเมนต์", chart: "คอมเมนต์รายวัน", daily: "รวมตามวันที่เผยแพร่โพสต์ จากสถิติล่าสุดของแต่ละโพสต์" },
  { key: "shares", label: "แชร์", chart: "แชร์รายวัน", daily: "รวมตามวันที่เผยแพร่โพสต์ จากสถิติล่าสุดของแต่ละโพสต์" },
];

const shortDate = (value: string, year = false) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok" });
const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const signed = (value: Metric) => metricSign(value) > 0 ? `+${formatMetric(value)}` : formatMetric(value);
const changeClass = (value: Metric) => metricSign(value) > 0 ? "text-success" : metricSign(value) < 0 ? "text-destructive" : "text-muted-foreground";
const names = (platforms: string[]) => platforms.map(platform => PLATFORM_LABELS[platform] ?? platform).join(", ");
const panel = "rounded-3xl border border-border bg-card";

function PlatformName({ platform }: { platform: string }) {
  return <span className="inline-flex items-center gap-2 font-semibold">
    <PlatformIcon platform={platform} size={14} />
    {PLATFORM_LABELS[platform] ?? platform}
  </span>;
}

/** A compact button that opens a checklist of platforms. At least one stays ticked. */
function PlatformFilter({ available, selected, onChange }: { available: string[]; selected: string[]; onChange: (next: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    // On the document, so Escape still closes after a disabled control has dropped focus.
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  const all = selected.length === available.length;
  const label = all ? "ทุกแพลตฟอร์ม" : selected.length === 1 ? PLATFORM_LABELS[selected[0]] ?? selected[0] : `${selected.length} แพลตฟอร์ม`;
  const toggle = (platform: string) => {
    const next = selected.includes(platform) ? selected.filter(item => item !== platform) : [...selected, platform];
    if (next.length) onChange(available.filter(item => next.includes(item)));
  };
  return <div ref={root} className="relative">
    <button ref={trigger} type="button" aria-haspopup="true" aria-expanded={open} aria-controls="platform-options" onClick={() => setOpen(value => !value)}
      className="inline-flex min-h-11 max-w-full items-center gap-2.5 rounded-full border border-border bg-card px-4 text-left text-sm font-semibold hover:border-input">
      <span aria-hidden="true" className="flex items-center gap-1">
        {selected.map(platform => <PlatformIcon key={platform} platform={platform} size={14} />)}
      </span>
      <span className="min-w-0 break-words"><span className="sr-only">แพลตฟอร์ม: </span>{label}</span>
      <ChevronDown size={16} aria-hidden="true" className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <div id="platform-options" role="group" aria-label="เลือกแพลตฟอร์ม"
      className="absolute left-0 z-30 mt-2 w-60 rounded-2xl border border-border bg-popover p-2 shadow-xl shadow-black/30">
      {available.map(platform => {
        const on = selected.includes(platform);
        return <label key={platform} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-sm hover:bg-secondary ${on ? "text-foreground" : "text-muted-foreground"}`}>
          <input type="checkbox" checked={on} disabled={on && selected.length === 1} onChange={() => toggle(platform)}
            className="h-4 w-4 accent-[var(--honey)] disabled:opacity-60" />
          <PlatformIcon platform={platform} size={16} />
          <span className="font-medium">{PLATFORM_LABELS[platform] ?? platform}</span>
        </label>;
      })}
      <div className="mt-1 border-t border-border pt-1">
        <button type="button" disabled={all} onClick={() => onChange(available)}
          className="flex min-h-11 w-full items-center rounded-xl px-3 text-sm text-primary hover:bg-secondary disabled:text-muted-foreground disabled:hover:bg-transparent">
          เลือกทั้งหมด
        </button>
      </div>
    </div>}
  </div>;
}

/** Who the numbers belong to. One account gets a full profile line; several get a card each, which narrows the page to it. */
function ProfileStrip({ accounts, onFocus }: { accounts: AccountOverview[]; onFocus: (platform: string) => void }) {
  if (accounts.length === 1) {
    const { account, latest } = accounts[0];
    const name = account.display_name ?? account.handle;
    return <section aria-label="บัญชีที่แสดง" className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
      <div className="flex min-w-0 items-center gap-4">
        <AccountAvatar src={account.avatar_url} name={name} size="lg" platform={account.platform} />
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <span className="truncate">{name}</span>
            {account.is_verified && <BadgeCheck size={18} className="shrink-0 text-primary" aria-label="บัญชียืนยันแล้ว" />}
          </h2>
          <a href={profileUrl(account.platform, account.handle)} target="_blank" rel="noopener noreferrer"
            className="mt-0.5 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary">
            @{account.handle} บน {PLATFORM_LABELS[account.platform] ?? account.platform}<ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        {([["ผู้ติดตาม", latest?.followers], ["ไลก์สะสม", latest?.likes], ["โพสต์", latest?.posts_count]] as const)
          .filter(([, value]) => value != null).map(([label, value]) => <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-display text-xl font-bold" title={formatMetric(value ?? null)}>{formatCompactMetric(value ?? null)}</dd>
          </div>)}
        {latest && <div>
          <dt className="text-xs text-muted-foreground">เก็บข้อมูลล่าสุด</dt>
          <dd className="pt-1 text-sm tabular-nums">{new Date(latest.fetched_at).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" })}</dd>
        </div>}
      </dl>
    </section>;
  }
  // Several platforms of one creator: one name and picture, then a chip per platform that narrows the page to it.
  const owners = accounts.map(item => item.account.display_name ?? item.account.handle);
  const name = [...owners].sort((a, b) => owners.filter(x => x === b).length - owners.filter(x => x === a).length)[0];
  const face = accounts.find(item => item.account.avatar_url)?.account;
  // The chips sit under the name at full width, so they still fit a narrow screen with large text.
  return <section aria-label="บัญชีที่แสดง" className="min-w-0">
    <div className="flex min-w-0 items-center gap-3">
      <AccountAvatar src={face?.avatar_url ?? null} name={name} />
      <h2 className="min-w-0 text-xl font-semibold tracking-tight break-words">{name}</h2>
    </div>
    <div>
      <ul className="mt-3 flex flex-wrap gap-2">
        {accounts.map(({ account, latest, followersChange }) => <li key={account.id}>
          <button type="button" onClick={() => onFocus(account.platform)}
            aria-label={`ดูเฉพาะ ${PLATFORM_LABELS[account.platform] ?? account.platform} @${account.handle}: ผู้ติดตาม ${formatMetric(latest?.followers ?? null)}`}
            className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 rounded-full border border-border px-3 text-sm hover:border-input">
            <PlatformIcon platform={account.platform} size={15} />
            <span className="font-display font-bold">{formatCompactMetric(latest?.followers ?? null)}</span>
            {followersChange !== null && metricSign(followersChange) !== 0 &&
              <span className={`text-xs font-semibold ${changeClass(followersChange)}`}>{signed(followersChange)}</span>}
          </button>
        </li>)}
      </ul>
    </div>
  </section>;
}

function AccountAvatar({ src, name, size = "md", platform }: { src: string | null; name: string; size?: "md" | "lg"; platform?: string }) {
  const [failed, setFailed] = useState(false);
  const box = size === "lg" ? "h-16 w-16 text-xl" : "h-10 w-10 text-sm";
  return <span className="relative shrink-0">
    <span className={`flex ${box} items-center justify-center overflow-hidden rounded-full border border-border bg-secondary font-semibold`}>
      {src && !failed /* eslint-disable-next-line @next/next/no-img-element */
        ? <img src={src} alt="" width={size === "lg" ? 64 : 40} height={size === "lg" ? 64 : 40} referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-full w-full object-cover" />
        : name.charAt(0).toUpperCase()}
    </span>
    {platform && <span aria-hidden="true" className={`absolute -right-1 -bottom-1 flex items-center justify-center rounded-full bg-background ring-2 ring-background ${size === "lg" ? "h-6 w-6" : "h-[18px] w-[18px]"}`}>
      <PlatformIcon platform={platform} size={size === "lg" ? 14 : 11} />
    </span>}
  </span>;
}

const average = (sum: Metric, count: number) => {
  const value = metricRatio(sum, count ? String(count) : null, 1, 0);
  return value === "—" ? value : formatMetric(value);
};

const B = ({ children }: { children: React.ReactNode }) => <strong className="font-semibold text-foreground">{children}</strong>;
const clip = (text: string, length = 42) => text.length > length ? `${text.slice(0, length).trim()}…` : text;

/** What changed in the period, in a few plain sentences built from the numbers on the page. Nothing is guessed: a sentence
 *  whose figures are missing is left out. */
function Summary({ days, views, viewsChange, viewsPartial, followers, previousFollowers, published, previousPublished, er, previousEr, driver }: {
  days: number; views: Metric; viewsChange: string | null; viewsPartial: boolean; followers: Metric; previousFollowers: Metric;
  published: number; previousPublished: number | null; er: string; previousEr: string;
  driver: { caption: string; platform: string; gained: Metric; share: string } | null;
}) {
  const direction = (value: string | null, up: string, down: string) => value === null || Number(value) === 0 ? null : Number(value) > 0 ? up : down;
  const lines: React.ReactNode[] = [];
  if (followers !== null) {
    const diff = previousFollowers === null ? null : String(Number(followers) - Number(previousFollowers));
    const way = direction(diff, "มากกว่า", "น้อยกว่า");
    lines.push(<><B>{signed(followers)}</B> ผู้ติดตามสุทธิ{way && <> {way}ช่วงก่อนหน้า ({signed(previousFollowers)})</>}</>);
  }
  if (published > 0) {
    const erDiff = er === "—" || previousEr === "—" ? null : (Number(er) - Number(previousEr)).toFixed(2);
    const way = direction(erDiff, "สูงขึ้น", "ต่ำลง");
    lines.push(<><B>{published}</B> โพสต์ใหม่{previousPublished !== null && previousPublished !== published && ` (ช่วงก่อน ${previousPublished})`}
      {er !== "—" && <> มี ER <B>{er}%</B>{way && <> {way} {erDiff!.replace("-", "")} จุด</>}</>}</>);
  } else lines.push(<>ไม่มีโพสต์ใหม่ในช่วงนี้</>);
  if (driver) lines.push(<><B>{driver.share}%</B> ของยอดวิวมาจากโพสต์เดียว “{clip(driver.caption)}” บน {PLATFORM_LABELS[driver.platform] ?? driver.platform} (+{formatCompactMetric(driver.gained)})</>);
  const way = direction(viewsChange, "เพิ่มขึ้น", "ลดลง");
  // The answer leads the page: views in one plain sentence, the rest as short lines that start with their figure.
  return <section aria-label={`สรุป ${days} วันนี้`} className="max-w-3xl">
    {views !== null && <p className="text-2xl leading-snug font-semibold tracking-tight text-balance sm:text-[1.75rem]">
      {days} วันนี้ได้ยอดวิว {formatCompactMetric(views)}{way && ` ${way} ${viewsChange!.replace("-", "")}% จากช่วงก่อนหน้า`}
    </p>}
    {views !== null && viewsPartial && <p className="mt-1 text-sm text-muted-foreground">ยังวัดยอดวิวได้ไม่ครบทุกวัน ดูหมายเหตุใต้กราฟ</p>}
    <ul className="mt-4 space-y-1.5 text-base leading-7 text-muted-foreground">
      {lines.map((line, index) => <li key={index}>{line}</li>)}
    </ul>
  </section>;
}

/** For one account: how its posts published in the period did, and the one that did best. */
function NewPostsPanel({ item }: { item: AccountOverview }) {
  const { posts, countsShares } = item;
  const best = item.topPosts[0];
  const rows: [string, string][] = [
    ["วิวมัธยฐานต่อโพสต์", formatMetric(posts.median_views)],
    ["วิวเฉลี่ยต่อโพสต์", average(posts.views, posts.measured)],
    ["Engagement rate", percentMetric(posts.engagement_rate)],
    ["แชร์ต่อ 1,000 วิว", countsShares ? metricRatio(posts.shares, posts.views, 1000, 1) : "—"],
    ["ไลก์เฉลี่ยต่อโพสต์", average(posts.likes, posts.measured)],
  ];
  return <div className="min-w-0 border-t border-border p-5 sm:p-6 xl:border-t-0 xl:border-l" aria-labelledby="new-posts" role="group">
    <div className="flex items-baseline justify-between gap-2">
      <h2 id="new-posts" className="text-lg font-semibold">ผลตอบรับของโพสต์ใหม่</h2>
      <span className="text-xs text-muted-foreground tabular-nums">{posts.published} โพสต์ มีสถิติ {posts.measured}</span>
    </div>
    {posts.published === 0
      ? <p className="py-10 text-center text-sm text-muted-foreground">ไม่มีโพสต์ที่เผยแพร่ในช่วงนี้</p>
      : <>
        <dl className="mt-3 divide-y divide-border">
          {rows.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 py-2.5">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="font-display text-base font-bold tabular-nums">{value}</dd>
          </div>)}
        </dl>
        {best && <div className="mt-4 border-t border-border pt-4">
          <p className="text-xs text-muted-foreground">โพสต์ที่ได้วิวมากที่สุด</p>
          <div className="mt-2 flex items-start gap-3">
            <PostCover src={best.thumbnail_url} />
            <div className="min-w-0 flex-1">
              {best.url
                ? <a href={best.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 text-sm hover:text-primary">{best.caption || "ไม่มีคำบรรยาย"}</a>
                : <p className="line-clamp-2 text-sm">{best.caption || "ไม่มีคำบรรยาย"}</p>}
              <p className="mt-1 font-display text-sm font-bold tabular-nums">{formatCompactMetric(best.views)} วิว
                <span className="ml-2 font-sans text-xs font-normal text-muted-foreground">ER {percentMetric(best.engagement_rate)}</span></p>
            </div>
          </div>
        </div>}
        <p className="mt-4 text-xs leading-5 text-muted-foreground">ค่าเฉลี่ยสูงกว่ามัธยฐานมาก แปลว่ามีโพสต์ไม่กี่โพสต์ที่ดึงยอดรวมขึ้น</p>
      </>}
  </div>;
}

interface SegmentProps { x?: number; y?: number; width?: number; height?: number; fill?: string; dataKey?: unknown; payload?: Record<string, unknown> }

/**
 * One segment of a stacked column. Segments are parted by a 2px gap on the side towards the baseline, and only the
 * segment at the far end of the stack gets the 4px rounded end; the baseline side stays square.
 */
function StackSegment({ x = 0, y = 0, width = 0, height = 0, fill, dataKey, payload = {}, keys }: SegmentProps & { keys: string[] }) {
  const value = Number(payload[String(dataKey)] ?? 0);
  if (!value || !width) return null;
  const same = keys.filter(key => Math.sign(Number(payload[key] ?? 0)) === Math.sign(value));
  const outer = same.at(-1) === dataKey, inner = same[0] === dataKey;
  const up = value > 0;
  let top = Math.min(y, y + height);
  let h = Math.abs(height);
  if (!inner) { h = Math.max(0, h - 2); if (!up) top += 2; }
  if (h <= 0) return null;
  const r = outer ? Math.min(4, h, width / 2) : 0;
  const bottom = top + h, right = x + width;
  const d = up
    ? `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${right - r}Q${right},${top} ${right},${top + r}V${bottom}Z`
    : `M${x},${top}V${bottom - r}Q${x},${bottom} ${x + r},${bottom}H${right - r}Q${right},${bottom} ${right},${bottom - r}V${top}Z`;
  return <path d={d} fill={fill} />;
}

/** Net follower change on each day with a snapshot, against the account's previous snapshot in the window. */
function followerDays(item: AccountOverview): Map<string, number> {
  const days = new Map<string, number>();
  let previous: number | null = null;
  for (const row of item.history) {
    const followers = safeChartNumber(row.followers);
    if (followers === null) continue;
    if (previous !== null) days.set(row.date, followers - previous);
    previous = followers;
  }
  return days;
}

function Change({ value }: { value: string | null }) {
  if (value === null) return <span className="text-xs text-muted-foreground">—</span>;
  const sign = metricSign(value);
  return <span className={`text-xs font-semibold tabular-nums ${sign > 0 ? "text-success" : sign < 0 ? "text-destructive" : "text-muted-foreground"}`}>
    {sign > 0 ? "▲" : sign < 0 ? "▼" : ""} {value.replace("-", "")}%
  </span>;
}

export function PlatformsOverview({ overview, initialPlatforms, youtubeVideosHref }: { overview: Overview; initialPlatforms: string[] | null; youtubeVideosHref?: string }) {
  const available = PLATFORM_ORDER.filter(platform => overview.accounts.some(item => item.account.platform === platform));
  const [selected, setSelected] = useState<string[]>(() => {
    const chosen = available.filter(platform => initialPlatforms?.includes(platform));
    if (chosen.length) return chosen;
    return available.includes(DEFAULT_PLATFORM) ? [DEFAULT_PLATFORM] : [...available];
  });
  const [ranking, setRanking] = useState<"published" | "gainers">("published");
  const [metric, setMetric] = useState<MetricKey>("views");

  const choose = (next: string[]) => {
    setSelected(next);
    // The data is already loaded; only the address changes so the view can be shared or reloaded.
    const isDefault = next.length === 1 && next[0] === DEFAULT_PLATFORM;
    const value = next.length === available.length ? "all" : next.join(",");
    const params = new URLSearchParams(window.location.search);
    if (isDefault) params.delete("platforms"); else params.set("platforms", value);
    const query = params.toString().replaceAll("%2C", ",");
    window.history.replaceState(null, "", query ? `/?${query}` : "/");
  };

  const accounts = overview.accounts.filter(item => selected.includes(item.account.platform));
  const start = overview.from;
  const dates = useMemo(() => Array.from({ length: overview.days }, (_, index) => shiftDate(start, index)), [start, overview.days]);
  // Weeks start on Monday; the first and last may hold fewer days of the period.
  const weeks = useMemo(() => {
    const groups: { key: string; dates: string[] }[] = [];
    for (const date of dates) {
      const weekday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
      const key = shiftDate(date, -weekday);
      if (groups.at(-1)?.key === key) groups.at(-1)!.dates.push(date); else groups.push({ key, dates: [date] });
    }
    return groups;
  }, [dates]);
  const [weekly, setWeekly] = useState(overview.days > 45);
  const followerChanges = useMemo(() => new Map(overview.accounts.map(item => [item.account.id, followerDays(item)])), [overview]);

  /** One account's value of a metric for the whole period: followers now, views gained, or post totals. */
  const accountValue = (item: AccountOverview, key: MetricKey): Metric =>
    key === "followers" ? item.latest?.followers ?? null : key === "views" ? item.viewGains.views : item.posts[key];
  const total = (key: MetricKey) => sumKnown(accounts.map(item => accountValue(item, key)));
  const dailyValue = (item: AccountOverview, date: string, key: MetricKey) =>
    key === "followers" ? followerChanges.get(item.account.id)?.get(date) ?? 0
      : key === "views" ? safeChartNumber(item.viewGains.daily.find(row => row.date === date)?.views ?? null) ?? 0
        : safeChartNumber(item.daily.find(row => row.date === date)?.[key] ?? null) ?? 0;

  // Changes compare the same accounts in both periods: an account without the earlier figure is left out.
  const compare = (current: (item: AccountOverview) => Metric, previous: (item: AccountOverview) => Metric) => {
    const both = accounts.filter(item => current(item) !== null && previous(item) !== null);
    return both.length ? percentChange(sumKnown(both.map(current)), sumKnown(both.map(previous))) : null;
  };
  const change = (key: MetricKey) => key === "followers" ? null
    : key === "views" ? compare(item => item.viewGains.views, item => item.previousViewGains)
      : compare(item => item.previous ? item.posts[key as PostKey] : null, item => item.previous?.[key as PostKey] ?? null);
  const compared = accounts.filter(item => item.previous !== null);
  const previousMissing = [...new Set(accounts.filter(item => item.previous === null).map(item => item.account.platform))];
  const noShares = [...new Set(accounts.filter(item => !item.countsShares).map(item => item.account.platform))];
  const noFollowers = [...new Set(accounts.filter(item => item.latest?.followers == null).map(item => item.account.platform))];
  const followersGained = sumKnown(accounts.map(item => item.followersChange));
  const previousFollowersGained = sumKnown(accounts.filter(item => item.followersChange !== null).map(item => item.previousFollowersChange));
  // Platforms whose daily post statistics do not yet cover the period: their view gains are partial.
  const partialViews = accounts.filter(item => item.viewGains.measuredDays < Math.min(overview.days, item.retentionDays ?? overview.days));

  const chart = weekly
    ? weeks.map(week => Object.fromEntries([["date", week.key], ["first", week.dates[0]], ["last", week.dates.at(-1)!], ["count", week.dates.length],
      ...accounts.map(item => [`a${item.account.id}`, week.dates.reduce((sum, date) => sum + dailyValue(item, date, metric), 0)])]))
    : dates.map(date => Object.fromEntries([["date", date],
      ...accounts.map(item => [`a${item.account.id}`, dailyValue(item, date, metric)])]));
  const partialWeeks = weekly && weeks.some(week => week.dates.length < 7);
  const bucketLabel = (date: string, long = false) => {
    if (!weekly) return shortDate(date, long);
    const week = weeks.find(item => item.key === date);
    if (!week) return shortDate(date, long);
    const first = week.dates[0], last = week.dates.at(-1)!;
    const days = week.dates.length < 7 && long ? ` (มีข้อมูล ${week.dates.length} วัน)` : "";
    return first === last ? `${shortDate(first, long)}${days}` : `${shortDate(first)} – ${shortDate(last, long)}${days}`;
  };
  const metricInfo = METRICS.find(item => item.key === metric)!;
  // Chart series in platform order, named by platform (and handle when one platform has several accounts).
  const series = accounts.map(item => ({
    key: `a${item.account.id}`, platform: item.account.platform,
    label: accounts.filter(other => other.account.platform === item.account.platform).length > 1
      ? `${PLATFORM_LABELS[item.account.platform] ?? item.account.platform} @${item.account.handle}` : PLATFORM_LABELS[item.account.platform] ?? item.account.platform,
  }));

  const er = metricRatio(sumKnown(accounts.map(item => item.posts.rated_interactions)), sumKnown(accounts.map(item => item.posts.rated_views)));
  const previousEr = compared.length === 0 ? "—" : metricRatio(sumKnown(compared.map(item => item.previous!.rated_interactions)),
    sumKnown(compared.map(item => item.previous!.rated_views)));
  const byPlatform = selected.map(platform => ({
    platform, value: sumKnown(accounts.filter(item => item.account.platform === platform).map(item => accountValue(item, metric))),
  }));
  const platformTotal = sumKnown(byPlatform.map(item => item.value));
  const topPosts = accounts.flatMap(item => item.topPosts.map(post => ({ ...post, platform: item.account.platform, handle: item.account.handle })))
    .sort((a, b) => (safeChartNumber(b.views) ?? 0) - (safeChartNumber(a.views) ?? 0)).slice(0, 8);
  const topGainers = accounts.flatMap(item => item.topGainers.map(post => ({ ...post, platform: item.account.platform, handle: item.account.handle })))
    .sort((a, b) => (safeChartNumber(b.views_gained) ?? 0) - (safeChartNumber(a.views_gained) ?? 0)).slice(0, 8);
  const limited = accounts.filter(item => item.retentionDays !== null && item.retentionDays < overview.days);
  const ranked = ranking === "published" ? topPosts : topGainers;
  const shares = byPlatform.map(item => ({ ...item, share: metricRatio(item.value, platformTotal, 100, 0) }));
  const viewsGained = total("views");
  const best = topGainers[0];
  const bestShare = best ? metricRatio(best.views_gained, viewsGained, 100, 0) : "—";
  // Only worth a sentence when one post carried a noticeable part of the period.
  const driver = best && bestShare !== "—" && Number(bestShare) >= 10
    ? { caption: best.caption || "ไม่มีคำบรรยาย", platform: best.platform, gained: best.views_gained, share: bestShare } : null;

  return <div className="space-y-12">
    <div className="space-y-8">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 flex-1"><ProfileStrip accounts={accounts} onFocus={platform => choose([platform])} /></div>
      <div className="shrink-0"><PlatformFilter available={available} selected={selected} onChange={choose} /></div>
    </div>
      <Summary days={overview.days} views={viewsGained} viewsChange={change("views")} viewsPartial={partialViews.length > 0}
        followers={followersGained} previousFollowers={previousFollowersGained}
        published={accounts.reduce((sum, item) => sum + item.posts.published, 0)}
        previousPublished={compared.length === accounts.length && compared.length ? compared.reduce((sum, item) => sum + item.previous!.published, 0) : null}
        er={er} previousEr={previousEr} driver={driver} />
    </div>

    {/* The instrument: picking a figure in the strip redraws the daily chart and the platform split below it. */}
    <div className="space-y-3">
      <section aria-label="สรุปสถิติ" className={`${panel} overflow-hidden`}>
        <div className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-3 xl:grid-cols-6">
          {METRICS.map(item => {
            const value = total(item.key);
            const active = metric === item.key;
            const missing = item.key === "shares" && noShares.length > 0;
            return <button key={item.key} type="button" aria-pressed={active} onClick={() => setMetric(item.key)}
              className={`group relative flex min-w-0 flex-col p-4 text-left transition-colors sm:p-5 ${active ? "bg-[#223042]" : "bg-card hover:bg-[#1f2a38]"}`}>
              <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-[3px] bg-honey transition-opacity ${active ? "opacity-100" : "opacity-0"}`} />
              <span className={`text-sm ${active ? "text-foreground" : "text-muted-foreground"}`}>{item.label}</span>
              <span className="mt-1 font-display text-[1.75rem] font-bold leading-tight tracking-tight sm:text-[2rem]" title={formatMetric(value)}>
                {formatCompactMetric(value)}
              </span>
              <span className="mt-1 min-h-5">
                {item.key === "followers"
                  ? <span className={`text-xs font-semibold tabular-nums ${changeClass(followersGained)}`}>{signed(followersGained)} ในช่วงนี้</span>
                  : <Change value={change(item.key)} />}
              </span>
              {item.key === "followers" && previousFollowersGained !== null &&
                <span className="mt-2 text-xs text-muted-foreground">{overview.days} วันก่อนหน้า {signed(previousFollowersGained)}</span>}
              {item.key === "followers" && noFollowers.length > 0 &&
                <span className="mt-1 text-xs text-muted-foreground">ไม่รวม {names(noFollowers)} (ยังไม่มีข้อมูล)</span>}
              {missing && <span className="mt-2 text-xs text-muted-foreground">ไม่รวม {names(noShares)}</span>}
            </button>;
          })}
          <div className="flex min-w-0 flex-col bg-card p-4 sm:p-5">
            <span className="text-sm text-muted-foreground">Engagement rate</span>
            <span className="mt-1 font-display text-[1.75rem] font-bold leading-tight tracking-tight sm:text-[2rem]">{er === "—" ? er : `${er}%`}</span>
            <span className="mt-1 text-xs text-muted-foreground">{overview.days} วันก่อนหน้า {previousEr === "—" ? "—" : `${previousEr}%`}</span>
          </div>
        </div>

        <div className="grid xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
          <div className="min-w-0 p-5 sm:p-6" aria-labelledby="daily-metric" role="group">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 id="daily-metric" className="text-lg font-semibold">
                {weekly ? metricInfo.chart.replace("รายวัน", "รายสัปดาห์") : metricInfo.chart}
              </h2>
              <div className="flex rounded-full border border-border p-0.5" role="group" aria-label="รวมกราฟ">
                {([[false, "รายวัน"], [true, "รายสัปดาห์"]] as const).map(([value, label]) =>
                  <button key={label} type="button" aria-pressed={weekly === value} onClick={() => setWeekly(value)}
                    className={`min-h-9 rounded-full px-3 text-xs font-semibold ${weekly === value ? "relative bg-muted text-foreground after:absolute after:bottom-0.5 after:left-1/2 after:h-[3px] after:w-5 after:-translate-x-1/2 after:rounded-full after:bg-honey" : "text-muted-foreground hover:text-foreground"}`}>
                    {label}
                  </button>)}
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{metricInfo.daily}{partialWeeks && " สัปดาห์แรกหรือสุดท้ายมีข้อมูลไม่ครบ 7 วัน"}</p>
            {series.length > 1 && <PlatformLegend items={series} className="mt-4" />}
            <div className="mt-3 h-64 sm:h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
                  <CartesianGrid stroke="var(--border)" strokeOpacity={0.6} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={value => bucketLabel(String(value))} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }}
                    tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={20} />
                  <YAxis tickFormatter={value => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value))}
                    stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
                  <Tooltip cursor={{ fill: "var(--foreground)", fillOpacity: 0.05 }} content={({ active, label, payload }) => {
                    const row = payload?.[0]?.payload as Record<string, number> | undefined;
                    if (!active || !row) return null;
                    return <ChartTooltipCard title={bucketLabel(String(label), true)}
                      rows={[...series].reverse().map(item => ({ ...item, value: Number(row[item.key] ?? 0).toLocaleString("th-TH") }))}
                      total={series.length > 1 ? series.reduce((sum, item) => sum + Number(row[item.key] ?? 0), 0).toLocaleString("th-TH") : undefined} />;
                  }} />
                  {series.map(item => <Bar key={item.key} dataKey={item.key} stackId="posts" maxBarSize={24}
                    fill={PLATFORM_COLORS[item.platform]} isAnimationActive={false}
                    shape={(props: unknown) => <StackSegment {...props as SegmentProps} keys={series.map(entry => entry.key)} />} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
            <details className="group mt-3 text-xs">
              <summary className="inline-flex min-h-9 items-center text-muted-foreground hover:text-foreground">ดูตัวเลขเป็นตาราง</summary>
              <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-border">
                <table className="w-full tabular-nums">
                  <caption className="sr-only">{weekly ? metricInfo.chart.replace("รายวัน", "รายสัปดาห์") : metricInfo.chart}</caption>
                  <thead className="sticky top-0 bg-muted text-muted-foreground"><tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium">{weekly ? "สัปดาห์" : "วันที่"}</th>
                    {series.map(item => <th key={item.key} scope="col" className="px-3 py-2 text-right font-medium">{item.label}</th>)}
                    {series.length > 1 && <th scope="col" className="px-3 py-2 text-right font-medium">รวม</th>}
                  </tr></thead>
                  <tbody>{chart.map(row => <tr key={String(row.date)} className="border-t border-border">
                    <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal text-muted-foreground">{bucketLabel(String(row.date), true)}</th>
                    {series.map(item => <td key={item.key} className="px-3 py-1.5 text-right">{Number(row[item.key] ?? 0).toLocaleString("th-TH")}</td>)}
                    {series.length > 1 && <td className="px-3 py-1.5 text-right font-semibold">
                      {series.reduce((sum, item) => sum + Number(row[item.key] ?? 0), 0).toLocaleString("th-TH")}</td>}
                  </tr>)}</tbody>
                </table>
              </div>
            </details>
          </div>

          {accounts.length === 1 ? <NewPostsPanel item={accounts[0]} /> : <>
          <div className="min-w-0 border-t border-border p-5 sm:p-6 xl:border-t-0 xl:border-l" aria-labelledby="by-platform" role="group">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="by-platform" className="text-lg font-semibold">แยกตามแพลตฟอร์ม</h2>
              <span className="text-xs text-muted-foreground">{metricInfo.label}</span>
            </div>
            <p className="mt-4 font-display text-3xl font-bold tracking-tight" title={formatMetric(platformTotal)}>{formatCompactMetric(platformTotal)}</p>
            <div className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
              {shares.map(item => item.share !== "—" && Number(item.share) > 0 &&
                <span key={item.platform} className="h-full first:rounded-l-full last:rounded-r-full" style={{ flexGrow: Number(item.share), background: PLATFORM_COLORS[item.platform] }} />)}
            </div>
            <ul className="mt-5 divide-y divide-border">
              {shares.map(item => <li key={item.platform} className="flex flex-wrap items-baseline justify-between gap-x-3 py-3 text-sm first:pt-0">
                <PlatformName platform={item.platform} />
                <span className="tabular-nums">
                  <span className="font-display font-semibold">{formatCompactMetric(item.value)}</span>
                  <span className="ml-2 inline-block min-w-10 text-right text-xs text-muted-foreground">{item.share === "—" ? "—" : `${item.share}%`}</span>
                </span>
              </li>)}
            </ul>
          </div>
          </>}
        </div>
      </section>

      <div className="max-w-4xl space-y-2 px-1 text-sm leading-6 text-muted-foreground">
        {partialViews.length > 0 && <p className="flex gap-2 text-warning">
          <TriangleAlert size={16} aria-hidden="true" className="mt-1 shrink-0" />
          <span>
            ยอดวิวที่ได้ยังไม่ครบ: วัดจากสถิติรายวันได้ {partialViews.map(item =>
              `${PLATFORM_LABELS[item.account.platform]} ${item.viewGains.measuredDays}/${Math.min(overview.days, item.retentionDays ?? overview.days)} วัน`).join(", ")}
            {" "}ตัวเลขจะครบขึ้นเมื่อผึ้งเก็บข้อมูลครบทุกวัน
          </span>
        </p>}
        {limited.map(item => <p key={item.account.id}>{PLATFORM_LABELS[item.account.platform]} เก็บข้อมูลได้ {item.retentionDays} วันตามนโยบายของแพลตฟอร์ม จึงแสดงตั้งแต่ {shortDate(item.windowStart, true)}</p>)}
        {/* How every figure on the page is counted, in one place instead of a footnote under each block. */}
        <details className="text-sm">
          <summary className="inline-flex min-h-11 items-center text-muted-foreground hover:text-foreground">วิธีนับตัวเลขในหน้านี้</summary>
          <ul className="mt-1 max-w-3xl list-disc space-y-1.5 pl-5 text-sm leading-6 text-muted-foreground">
            <li>ยอดวิวที่ได้ คือวิวที่เพิ่มขึ้นของทุกโพสต์ในช่วงนี้ รวมโพสต์เก่า ส่วนไลก์ คอมเมนต์ แชร์ และ ER นับจากโพสต์ที่เผยแพร่ในช่วงนี้</li>
            <li>ลูกศรเทียบกับ {overview.days} วันก่อนหน้า{previousMissing.length > 0 && ` ไม่รวม ${names(previousMissing)} ซึ่งเก็บข้อมูลย้อนหลังไม่ถึง`}</li>
            <li>Engagement rate = (ไลก์ + คอมเมนต์ + แชร์) ÷ ยอดวิว × 100 จากสถิติล่าสุดของแต่ละโพสต์{noShares.length > 0 && ` ${names(noShares)} ไม่เปิดเผยยอดแชร์ จึงคิดจากไลก์และคอมเมนต์เท่านั้น`}</li>
            <li>โพสต์ที่ไม่มียอดวิว (เช่น รูปภาพบน Instagram หรือโพสต์ข้อความบน Facebook) หรือที่แพลตฟอร์มไม่ได้ส่งยอดไลก์ คอมเมนต์ หรือแชร์มา จะไม่ถูกนำมาคิด</li>
            <li>วิวมัธยฐานช่วยลดผลของโพสต์ไวรัล แต่ละแพลตฟอร์มนับยอดวิวไม่เหมือนกัน จึงควรดู ER ประกอบเมื่อเทียบข้ามแพลตฟอร์ม</li>
          </ul>
        </details>
      </div>
    </div>

    <section aria-labelledby="platforms-table">
      <h2 id="platforms-table" className="text-xl font-semibold tracking-tight">เทียบทุกบัญชี</h2>
      <p className="mt-1 text-sm text-muted-foreground">โพสต์ใหม่ คือโพสต์ที่เผยแพร่ในช่วงนี้</p>
      {/* The account column stays pinned while the figures scroll sideways on narrow screens. */}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-y border-border bg-muted text-left text-xs text-muted-foreground">
            {["บัญชี", "ผู้ติดตาม", "เปลี่ยนแปลง", "ยอดวิวที่ได้", "โพสต์ใหม่", "วิวมัธยฐานโพสต์ใหม่", "Engagement rate"].map((label, index) =>
              <th key={label} scope="col" className={`whitespace-nowrap px-4 py-2.5 font-medium sm:px-6 ${index ? "text-right" : "sticky left-0 z-10 bg-muted"}`}>{label}</th>)}
          </tr></thead>
          <tbody>{accounts.map(item => <tr key={item.account.id} className="border-b border-border last:border-0">
            <th scope="row" className="sticky left-0 z-10 w-44 max-w-44 bg-background py-4 pr-3 pl-4 text-left font-normal sm:w-auto sm:max-w-none sm:min-w-56 sm:pr-6 sm:pl-7">
              <span aria-hidden="true" className="absolute inset-y-3 left-0 w-[3px] rounded-r-full" style={{ background: PLATFORM_COLORS[item.account.platform] }} />
              <span className="flex items-center gap-3">
                <span className="hidden sm:block"><AccountAvatar src={item.account.avatar_url} name={item.account.display_name ?? item.account.handle} /></span>
                <span className="min-w-0">
                  <PlatformName platform={item.account.platform} />
                  <a href={profileUrl(item.account.platform, item.account.handle)} target="_blank" rel="noopener noreferrer"
                    className="mt-0.5 block truncate text-xs text-muted-foreground hover:text-primary">
                    {item.account.display_name ?? item.account.handle} @{item.account.handle} ↗
                  </a>
                  {item.latest?.posts_count != null && <span className="text-xs text-muted-foreground">{formatMetric(item.latest.posts_count)} โพสต์</span>}
                  {item.account.platform === "youtube" && youtubeVideosHref &&
                    <Link href={youtubeVideosHref} className="ml-2 text-xs text-primary hover:underline">รายการวิดีโอ</Link>}
                </span>
              </span>
            </th>
            <td className="whitespace-nowrap px-4 py-4 text-right font-display text-base font-bold tabular-nums sm:px-6">{formatMetric(item.latest?.followers)}</td>
            <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums sm:px-6">
              <span className={`font-display font-semibold ${changeClass(item.followersChange)}`}>{signed(item.followersChange)}</span>
              {item.followersBaselineDate && <p className="text-xs text-muted-foreground">จาก {shortDate(item.followersBaselineDate, true)}</p>}
            </td>
            <td className="whitespace-nowrap px-4 py-4 text-right font-display tabular-nums sm:px-6">
              {formatMetric(item.viewGains.views)}
              <p className="font-sans text-xs text-muted-foreground">วัดได้ {item.viewGains.measuredDays} วัน</p>
            </td>
            <td className="whitespace-nowrap px-4 py-4 text-right font-display tabular-nums sm:px-6">{formatMetric(item.posts.published)}</td>
            <td className="whitespace-nowrap px-4 py-4 text-right font-display tabular-nums sm:px-6">{formatMetric(item.posts.median_views)}</td>
            <td className="min-w-32 px-4 py-4 text-right tabular-nums sm:px-6">
              <span className="font-display font-semibold">{percentMetric(item.posts.engagement_rate)}</span>
              {item.posts.published > 0 && <p className="text-xs text-muted-foreground">คิดจาก {item.posts.rated} จาก {item.posts.published} โพสต์{item.countsShares ? "" : " (ไม่รวมแชร์)"}</p>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>

    <PlatformsGrowthChart series={accounts.map(item => ({
      key: `a${item.account.id}`, platform: item.account.platform,
      label: `${PLATFORM_LABELS[item.account.platform] ?? item.account.platform} @${item.account.handle}`, history: item.history,
    }))} />

    <section aria-labelledby="platforms-top-posts">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 id="platforms-top-posts" className="text-xl font-semibold tracking-tight">{ranking === "published" ? "โพสต์ใหม่ที่มียอดวิวสูงสุด" : "โพสต์ที่ยอดวิวเพิ่มสูงสุด"}</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">{ranking === "published"
            ? `โพสต์ที่เผยแพร่ในช่วงนี้ เรียงตามยอดสะสมล่าสุด ยอดวิวแต่ละแพลตฟอร์มนับต่างกัน ควรดู engagement rate ประกอบ`
            : `ยอดวิวที่เพิ่มขึ้นในช่วงนี้ รวมโพสต์เก่า เฉพาะโพสต์ที่มีสถิติรายวันพอคำนวณ`}</p>
        </div>
        <div className="flex rounded-full border border-border p-1" role="group" aria-label="จัดอันดับโพสต์">
          {(["published", "gainers"] as const).map(value => <button key={value} type="button" onClick={() => setRanking(value)} aria-pressed={ranking === value}
            className={`min-h-9 rounded-full px-4 text-sm font-medium ${ranking === value ? "relative bg-muted text-foreground after:absolute after:bottom-0.5 after:left-1/2 after:h-[3px] after:w-5 after:-translate-x-1/2 after:rounded-full after:bg-honey" : "text-muted-foreground hover:text-foreground"}`}>
            {value === "published" ? "โพสต์ใหม่" : "ยอดวิวเพิ่ม"}
          </button>)}
        </div>
      </div>
      {ranked.length === 0
        ? <p className="py-12 text-center text-sm text-muted-foreground">{ranking === "published" ? "ยังไม่มีโพสต์ที่มียอดวิวในช่วงนี้" : "ยังไม่มีโพสต์ที่มีข้อมูลพอคำนวณยอดวิวเพิ่ม"}</p>
        : <ol className="mt-6 gap-x-10 lg:columns-2">
          {ranked.map((post, index) => <li key={`${post.platform}:${post.post_id}`}
            className="flex min-w-0 break-inside-avoid flex-wrap items-start gap-3 border-t border-border py-4 sm:flex-nowrap sm:gap-4">
            <span className={`w-6 shrink-0 pt-1 font-display font-bold tabular-nums ${index < 3 ? "text-lg text-foreground" : "text-sm text-muted-foreground"}`}>{index + 1}</span>
            <PostCover src={post.thumbnail_url} />
            <div className="min-w-0 flex-1 basis-32">
              <p className="flex flex-wrap items-center gap-x-2 text-xs"><PlatformName platform={post.platform} /><span className="min-w-0 break-all text-muted-foreground">@{post.handle}</span></p>
              <div className="mt-1"><ExpandableCaption text={post.caption || "ไม่มีคำบรรยาย"} href={post.url ?? undefined} /></div>
              {post.published_at && <p className="mt-1 text-xs text-muted-foreground">
                {new Date(post.published_at).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" })}
              </p>}
            </div>
            <div className="ml-auto shrink-0 text-right">
              {"views_gained" in post
                ? <>
                  <p className="font-display text-lg font-bold tabular-nums text-primary">+{formatCompactMetric(post.views_gained)}<span className="ml-1 font-sans text-xs font-normal text-muted-foreground">วิว</span></p>
                  <p className="text-xs text-muted-foreground">รวม {formatCompactMetric(post.views)}</p>
                </>
                : <>
                  <p className="font-display text-lg font-bold tabular-nums">{formatCompactMetric(post.views)}<span className="ml-1 font-sans text-xs font-normal text-muted-foreground">วิว</span></p>
                  <p className="text-xs text-muted-foreground">ER {percentMetric(post.engagement_rate)}</p>
                </>}
            </div>
          </li>)}
        </ol>}
    </section>
  </div>;
}
