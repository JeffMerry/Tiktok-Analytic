"use client";

import { useState } from "react";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine,
} from "recharts";

import { type Metric, safeChartNumber, formatMetric } from "@/lib/metrics";
interface FollowerPoint {
  date: string;
  followersTotal: Metric;
  followers: Metric;
}

const formatDate = (value: string, full = false) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", {
    day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok",
  });
const compact = (value: number) => new Intl.NumberFormat("en", {
  notation: "compact", maximumFractionDigits: 1,
}).format(value);

export function FollowersChart({ points, loading = false, approximate = false }: { points: FollowerPoint[]; loading?: boolean; approximate?: boolean }) {
  const [view, setView] = useState<"total" | "daily">("total");
  const cumulative = view === "total";
  const dataKey = cumulative ? "followersTotal" : "followers";
  const label = cumulative ? "ผู้ติดตามสะสม" : "ผู้ติดตามเพิ่มสุทธิรายวัน";
  const chartPoints = points.map(point => ({ ...point, followersTotal: safeChartNumber(point.followersTotal), followers: safeChartNumber(point.followers) }));
  const hasData = chartPoints.some(point => point[dataKey] != null);
  const unsafePoints = points.filter(point => point[dataKey] != null && safeChartNumber(point[dataKey]) === null);

  const axes = <>
    <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
    <XAxis dataKey="date" tickFormatter={value => formatDate(value)}
      stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} minTickGap={25} />
    <YAxis tickFormatter={compact} domain={cumulative ? ["auto", "auto"] : undefined}
      allowDecimals={false} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} width={60} />
    <Tooltip
      cursor={cumulative
        ? { stroke: "var(--muted-foreground)", strokeDasharray: "4 4" }
        : { fill: "var(--primary)", fillOpacity: 0.06 }}
      labelFormatter={value => formatDate(String(value), true)}
      formatter={value => [typeof value === "number" ? `${value.toLocaleString("th-TH")} คน` : "—", label]}
      contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--foreground)" }}
    />
  </>;

  return <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6" aria-label="กราฟผู้ติดตาม">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">การเติบโตของผู้ติดตาม</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {cumulative ? "ยอดผู้ติดตามที่บันทึกในแต่ละวัน (คน)" : "จำนวนผู้ติดตามที่เพิ่มหรือลดจากวันก่อนหน้า (คน)"}
        </p>
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="มุมมองกราฟผู้ติดตาม">
        {([{ key: "total", label: "ยอดสะสม" }, { key: "daily", label: "เพิ่มสุทธิรายวัน" }] as const).map(option =>
          <button key={option.key} onClick={() => setView(option.key)} aria-pressed={view === option.key}
            className={`min-h-11 rounded-lg px-3 py-2 text-sm ${view === option.key ? "bg-action text-white" : "bg-muted text-muted-foreground"}`}>
            {option.label}
          </button>)}
      </div>
    </div>
    <div className="relative mt-5 h-64" aria-busy={loading}>
      <div className={`h-full ${loading ? "invisible" : ""}`} aria-hidden={loading} inert={loading}>
      {!hasData ? <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {cumulative ? "ยังไม่มีประวัติผู้ติดตามในช่วงที่เลือก" : "ยังไม่มีข้อมูลสองวันติดกันสำหรับคำนวณผลต่างรายวัน"}
      </p> : <ResponsiveContainer width="100%" height="100%">
        {cumulative ? <LineChart data={chartPoints} margin={{ top: 12, right: 18, left: 0, bottom: 0 }}>
          {axes}
          <Line type="linear" dataKey="followersTotal" stroke="var(--chart-2)" strokeWidth={2.5}
            dot={{ r: 3, strokeWidth: 2, fill: "var(--card)" }}
            activeDot={{ r: 5, stroke: "var(--card)", strokeWidth: 2 }}
            connectNulls={false} isAnimationActive={false} />
        </LineChart> : <BarChart data={chartPoints} margin={{ top: 12, right: 18, left: 0, bottom: 0 }}>
          {axes}
          <ReferenceLine y={0} stroke="var(--muted-foreground)" />
          <Bar dataKey="followers" fill="var(--chart-2)" maxBarSize={52} radius={[3, 3, 0, 0]} isAnimationActive={false}>
            {chartPoints.map(point => <Cell key={point.date} fill={(point.followers ?? 0) < 0 ? "var(--chart-3)" : "var(--chart-2)"} />)}
          </Bar>
        </BarChart>}
      </ResponsiveContainer>}
      </div>
      {loading && <div aria-hidden="true" className="absolute inset-0 flex items-center justify-center border-b border-border bg-muted/40 text-sm text-muted-foreground">กำลังโหลดกราฟ…</div>}
    </div>
    {unsafePoints.length > 0 && <details className="mt-3 text-xs text-muted-foreground"><summary>มี {unsafePoints.length} วันที่ตัวเลขเกินช่วงที่กราฟแสดงได้อย่างแม่นยำ ดูค่าจริง</summary><dl className="mt-2 space-y-1">{unsafePoints.map(point=><div key={point.date} className="flex flex-wrap justify-between gap-2"><dt>{formatDate(point.date,true)}</dt><dd>{formatMetric(point[dataKey])} คน</dd></div>)}</dl></details>}
    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
      {cumulative
        ? "แกนตั้งแสดงยอดผู้ติดตามสะสมและอาจไม่เริ่มที่ศูนย์ วันที่ไม่มีข้อมูลเว้นเส้นว่าง"
        : "แท่งเหนือศูนย์แสดงยอดเพิ่ม ใต้ศูนย์แสดงยอดลด วันที่ขาดข้อมูลไม่แสดงแท่ง ผลต่างคำนวณจากการบันทึกแต่ละวัน"}
    </p>
    {approximate && <p className="mt-1 text-xs text-muted-foreground">ยอดผู้ติดตามบางวันเป็นค่าปัดเศษ ผลต่างจากข้อมูลเหล่านี้จึงเป็นค่าประมาณ</p>}
  </section>;
}
