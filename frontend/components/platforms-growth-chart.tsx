"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Clapperboard } from "lucide-react";
import { type Metric, safeChartNumber } from "@/lib/metrics";
import { ChartTooltipCard, PlatformLegend } from "@/components/platform-icon";
import { PLATFORM_COLORS } from "@/lib/platforms";


export interface GrowthSeries { key: string; platform: string; label: string; history: { date: string; followers: Metric }[] }

const formatDate = (value: string, full = false) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", { day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok" });

/**
 * Follower growth of each account as a percentage of its first follower count in the window, so accounts of
 * different sizes share one axis. Days without a snapshot stay as gaps.
 */
export function PlatformsGrowthChart({ series }: { series: GrowthSeries[] }) {
  const byDate = new Map<string, Record<string, number | string | null>>();
  const plotted: GrowthSeries[] = [];
  for (const item of series) {
    const values = item.history.map(row => ({ date: row.date, followers: safeChartNumber(row.followers) }));
    const base = values.find(row => row.followers !== null && row.followers > 0)?.followers ?? null;
    if (base === null || values.filter(row => row.followers !== null).length < 2) continue;
    plotted.push(item);
    for (const row of values) {
      const point = byDate.get(row.date) ?? { date: row.date };
      point[item.key] = row.followers === null ? null : Number(((row.followers - base) / base * 100).toFixed(2));
      byDate.set(row.date, point);
    }
  }
  const points = [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  // Each line ends in a dot on its latest day, so the reader finds where every account stands now.
  const lastIndex = Object.fromEntries(plotted.map(item => [item.key, points.findLastIndex(point => typeof point[item.key] === "number")]));
  const percent = (value: unknown) => typeof value === "number" ? `${value > 0 ? "+" : ""}${value.toLocaleString("th-TH")}%` : "—";

  return <section aria-label="กราฟการเติบโตของผู้ติดตามทุกแพลตฟอร์ม">
    <h2 className="text-xl font-semibold tracking-tight">การเติบโตของผู้ติดตาม</h2>
    <p className="mt-1 text-sm text-muted-foreground">เปลี่ยนแปลงเป็น % เทียบกับยอดผู้ติดตามวันแรกที่มีข้อมูลในช่วงนี้ ของแต่ละบัญชี</p>
    {plotted.length === 0
      ? <p className="py-12 text-center text-sm text-muted-foreground">ต้องมีสถิติผู้ติดตามอย่างน้อย 2 วันในช่วงนี้จึงจะแสดงกราฟได้</p>
      : <>
      <PlatformLegend items={plotted} className="mt-4" />
      <div className="mt-3 h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="date" tickFormatter={value => formatDate(String(value))} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }}
              tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={25} />
            <YAxis tickFormatter={value => `${value}%`} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
            <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }} content={({ active, label, payload }) => {
              const row = payload?.[0]?.payload as Record<string, unknown> | undefined;
              if (!active || !row) return null;
              return <ChartTooltipCard title={formatDate(String(label), true)} rows={plotted.map(item => ({ ...item, value: percent(row[item.key]) }))} />;
            }} />
            {plotted.map(item => <Line key={item.key} dataKey={item.key} stroke={PLATFORM_COLORS[item.platform]} strokeWidth={2}
              strokeLinecap="round" strokeLinejoin="round" connectNulls={false} isAnimationActive={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              dot={props => props.index === lastIndex[item.key]
                ? <circle key={`end-${item.key}`} cx={props.cx} cy={props.cy} r={4} fill={PLATFORM_COLORS[item.platform]} stroke="var(--card)" strokeWidth={2} />
                : <g key={`${item.key}-${props.index}`} />} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-3 text-xs">
        <summary className="inline-flex min-h-9 items-center text-muted-foreground hover:text-foreground">ดูตัวเลขเป็นตาราง</summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-border">
          <table className="w-full tabular-nums">
            <caption className="sr-only">การเติบโตของผู้ติดตามเป็น % ของแต่ละบัญชี</caption>
            <thead className="sticky top-0 bg-muted text-muted-foreground"><tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">วันที่</th>
              {plotted.map(item => <th key={item.key} scope="col" className="px-3 py-2 text-right font-medium">{item.label}</th>)}
            </tr></thead>
            <tbody>{points.map(point => <tr key={String(point.date)} className="border-t border-border">
              <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal text-muted-foreground">{formatDate(String(point.date), true)}</th>
              {plotted.map(item => <td key={item.key} className="px-3 py-1.5 text-right">{percent(point[item.key])}</td>)}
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
