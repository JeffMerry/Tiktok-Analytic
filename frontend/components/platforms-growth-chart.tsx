"use client";

import { useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Clapperboard } from "lucide-react";
import { type Metric, safeChartNumber } from "@/lib/metrics";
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

  return <section className="rounded-3xl border border-border bg-card p-5 sm:p-6" aria-label="กราฟการเติบโตของผู้ติดตามทุกแพลตฟอร์ม">
    <h2 className="text-lg font-semibold">การเติบโตของผู้ติดตาม</h2>
    <p className="mt-1 text-xs text-muted-foreground">เปลี่ยนแปลงเป็น % เทียบกับยอดผู้ติดตามวันแรกที่มีข้อมูลในช่วงนี้ ของแต่ละบัญชี</p>
    {plotted.length === 0
      ? <p className="py-12 text-center text-sm text-muted-foreground">ต้องมีสถิติผู้ติดตามอย่างน้อย 2 วันในช่วงนี้จึงจะแสดงกราฟได้</p>
      : <div className="mt-5 h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="2 6" vertical={false} />
            <XAxis dataKey="date" tickFormatter={value => formatDate(String(value))} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} minTickGap={25} />
            <YAxis tickFormatter={value => `${value}%`} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} width={56} />
            <Tooltip labelFormatter={value => formatDate(String(value), true)}
              formatter={(value, name) => [typeof value === "number" ? `${value > 0 ? "+" : ""}${value.toLocaleString("th-TH")}%` : "—",
                plotted.find(item => item.key === name)?.label ?? String(name)]}
              contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--foreground)" }} />
            <Legend formatter={value => plotted.find(item => item.key === value)?.label ?? value} wrapperStyle={{ fontSize: 12 }} />
            {plotted.map(item => <Line key={item.key} dataKey={item.key} stroke={PLATFORM_COLORS[item.platform]} strokeWidth={2}
              dot={false} connectNulls={false} isAnimationActive={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>}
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
