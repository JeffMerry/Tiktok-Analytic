"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Clapperboard } from "lucide-react";
import { type Metric, safeChartNumber } from "@/lib/metrics";
import { ChartTooltipCard, PlatformIcon } from "@/components/platform-icon";
import { PLATFORM_COLORS } from "@/lib/platforms";


export interface GrowthSeries { key: string; platform: string; label: string; history: { date: string; followers: Metric }[] }

const formatDate = (value: string, full = false) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", { day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok" });

const count = (value: number) => value.toLocaleString("th-TH");
const signedCount = (value: number) => `${value > 0 ? "+" : ""}${count(value)}`;
const signedPercent = (value: number) => `${value > 0 ? "+" : ""}${value.toLocaleString("th-TH", { maximumFractionDigits: 2 })}%`;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const DAY = 86_400_000;

/**
 * Follower growth over the window. One account is drawn in followers, so the axis reads as the account's real size.
 * Several accounts are drawn as a percentage of each one's first follower count in the window, so accounts of
 * different sizes share one axis. Either way the answer, how many followers were gained, sits above the chart.
 * Days without a snapshot stay as gaps.
 */
export function PlatformsGrowthChart({ series }: { series: GrowthSeries[] }) {
  const byDate = new Map<string, Record<string, number | string | null>>();
  const plotted: (GrowthSeries & { first: number; last: number; gained: number; change: number; from: string; to: string })[] = [];
  for (const item of series) {
    const values = item.history.map(row => ({ date: row.date, followers: safeChartNumber(row.followers) }))
      .filter((row): row is { date: string; followers: number } => row.followers !== null);
    if (values.length < 2 || values[0].followers <= 0) continue;
    const first = values[0], last = values[values.length - 1];
    plotted.push({ ...item, first: first.followers, last: last.followers, gained: last.followers - first.followers,
      change: Number(((last.followers - first.followers) / first.followers * 100).toFixed(2)), from: first.date, to: last.date });
  }
  const absolute = plotted.length === 1;
  for (const item of plotted) for (const row of item.history) {
    const followers = safeChartNumber(row.followers);
    const point = byDate.get(row.date) ?? { date: row.date };
    point[`${item.key}_n`] = followers;
    point[item.key] = followers === null ? null : absolute ? followers : Number(((followers - item.first) / item.first * 100).toFixed(2));
    byDate.set(row.date, point);
  }
  const points = [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  // Each line ends in a dot on its latest day, so the reader finds where every account stands now.
  const lastIndex = Object.fromEntries(plotted.map(item => [item.key, points.findLastIndex(point => typeof point[item.key] === "number")]));
  // A date every seven days, counted back from the latest one so today always has a label.
  const ticks = points.filter((_, index) => (points.length - 1 - index) % 7 === 0).map(point => String(point.date));
  const span = (item: (typeof plotted)[number]) => Math.round((Date.parse(item.to) - Date.parse(item.from)) / DAY);
  const reading = (row: Record<string, unknown>, key: string) => {
    const followers = row[`${key}_n`], value = row[key];
    if (typeof followers !== "number" || typeof value !== "number") return "—";
    return absolute ? `${count(followers)} คน` : `${signedPercent(value)} (${count(followers)})`;
  };

  return <section aria-labelledby="follower-growth">
    <h2 id="follower-growth" className="text-xl font-semibold tracking-tight">การเติบโตของผู้ติดตาม</h2>
    {plotted.length === 0
      ? <p className="py-12 text-center text-sm text-muted-foreground">ต้องมีสถิติผู้ติดตามอย่างน้อย 2 วันในช่วงนี้จึงจะแสดงกราฟได้</p>
      : <>
      {absolute
        ? <p className="mt-2 text-base text-muted-foreground">
            <span className="font-display text-2xl font-bold text-foreground">{signedCount(plotted[0].gained)} คน</span>
            <span className="ml-2">({signedPercent(plotted[0].change)}) ใน {span(plotted[0])} วัน ตั้งแต่ {formatDate(plotted[0].from)}</span>
          </p>
        : <>
          <p className="mt-1 text-sm text-muted-foreground">เทียบเป็น % กับวันแรกที่มีข้อมูลในช่วงนี้ เพราะแต่ละบัญชีมีผู้ติดตามไม่เท่ากัน</p>
          {/* The figures double as the legend: each account's logo, name and what it gained. */}
          <ul aria-label="ผู้ติดตามที่เพิ่มขึ้นของแต่ละบัญชี" className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
            {plotted.map(item => <li key={item.key} className="min-w-0">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <PlatformIcon platform={item.platform} size={13} />{item.label}
              </span>
              <span className="font-display text-lg font-bold">{signedPercent(item.change)}</span>
              <span className="ml-2 text-sm text-muted-foreground">{signedCount(item.gained)} คน</span>
            </li>)}
          </ul>
        </>}
      <div className="mt-4 h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 24, right: 24, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="date" ticks={ticks} interval={0} tickFormatter={value => formatDate(String(value))} stroke="var(--muted-foreground)"
              tick={{ fontSize: 11 }} tickLine={false} axisLine={{ stroke: "var(--border)" }} />
            <YAxis domain={absolute ? ["auto", "auto"] : undefined} tickFormatter={value => absolute ? compact.format(Number(value)) : `${value}%`}
              stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
            <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }} content={({ active, label, payload }) => {
              const row = payload?.[0]?.payload as Record<string, unknown> | undefined;
              if (!active || !row) return null;
              return <ChartTooltipCard title={formatDate(String(label), true)} rows={plotted.map(item => ({ ...item, value: reading(row, item.key) }))} />;
            }} />
            {plotted.map(item => <Line key={item.key} dataKey={item.key} stroke={PLATFORM_COLORS[item.platform]} strokeWidth={2}
              strokeLinecap="round" strokeLinejoin="round" connectNulls={false} isAnimationActive={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              dot={props => props.index === lastIndex[item.key]
                ? <g key={`end-${item.key}`}>
                    <circle cx={props.cx} cy={props.cy} r={4} fill={PLATFORM_COLORS[item.platform]} stroke="var(--card)" strokeWidth={2} />
                    {/* One account: its latest count sits at the end of the line. */}
                    {absolute && <text x={(props.cx ?? 0) - 8} y={(props.cy ?? 0) - 10} textAnchor="end" fill="var(--foreground)" fontSize={12} fontWeight={600}>
                      {count(item.last)}
                    </text>}
                  </g>
                : <g key={`${item.key}-${props.index}`} />} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-3 text-xs">
        <summary className="inline-flex min-h-9 items-center text-muted-foreground hover:text-foreground">ดูตัวเลขเป็นตาราง</summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-border">
          <table className="w-full tabular-nums">
            <caption className="sr-only">ผู้ติดตามรายวันของแต่ละบัญชี</caption>
            <thead className="sticky top-0 bg-muted text-muted-foreground"><tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">วันที่</th>
              {plotted.map(item => <th key={item.key} scope="col" className="px-3 py-2 text-right font-medium">{item.label}</th>)}
            </tr></thead>
            <tbody>{points.map(point => <tr key={String(point.date)} className="border-t border-border">
              <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal text-muted-foreground">{formatDate(String(point.date), true)}</th>
              {plotted.map(item => <td key={item.key} className="px-3 py-1.5 text-right">{reading(point, item.key)}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </details>
      </>}
  </section>;
}

/** A post cover that falls back to a plain placeholder when the image cannot be loaded. */
export function PostCover({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  return <div className="flex h-20 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary text-muted-foreground">
    {src && !failed
      /* eslint-disable-next-line @next/next/no-img-element */
      ? <img src={src} alt="" width={56} height={80} referrerPolicy="no-referrer" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      : <Clapperboard size={18} aria-hidden="true" />}
  </div>;
}
