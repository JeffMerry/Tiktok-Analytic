"use client";

import { useState } from "react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from "recharts";

export interface GrowthPoint {
  date: string;
  label: string;
  fullLabel?: string;
  followers: number;
  views: number | null;
  likes: number;
  videoCount: number;
}

export interface GrowthMetricSummary {
  current: number | null;
  diff: number | null;
  percent: number | null;
}

export interface GrowthData {
  days: number;
  chartData: GrowthPoint[];
  coverage?: { firstDate: string | null; lastDate: string | null; observedDays: number };
  summary: {
    periodText?: string;
    comparisonText?: string;
    followers: GrowthMetricSummary;
    views: GrowthMetricSummary;
    likes: GrowthMetricSummary;
    videoCount: GrowthMetricSummary;
  };
}

const tabs = {
  followers: { label: "ผู้ติดตาม", color: "var(--chart-2)" },
  views: { label: "ยอดวิว", color: "var(--chart-1)" },
  likes: { label: "ยอดไลก์", color: "var(--chart-3)" },
  videoCount: { label: "จำนวนคลิป", color: "var(--chart-4)" },
};
type Metric = keyof typeof tabs;
const compact = (value: number) => new Intl.NumberFormat("th-TH", { notation: "compact" }).format(value);
const signed = (value: number) => `${value > 0 ? "+" : ""}${value.toLocaleString("th-TH")}`;

function GrowthTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: GrowthPoint }[] }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="rounded-xl border border-border bg-card p-3 text-xs shadow-none">
      <p className="mb-2 font-semibold text-foreground">{point.fullLabel || point.label}</p>
      {(Object.keys(tabs) as Metric[]).map(key => (
        <p key={key} className="flex justify-between gap-4 text-foreground">
          <span>{tabs[key].label}</span>
          <span>{point[key]?.toLocaleString("th-TH") ?? "ข้อมูลไม่ครบ"}</span>
        </p>
      ))}
    </div>
  );
}

export function GrowthChartCard({ data, loading }: { data?: GrowthData | null; loading?: boolean }) {
  const [activeTab, setActiveTab] = useState<Metric>("followers");
  const points = data?.chartData ?? [];
  const config = tabs[activeTab];
  const enoughData = points.filter(point => point[activeTab] !== null).length >= 2;

  return (
    <div className="grid grid-cols-1 overflow-hidden rounded-[20px] border border-border bg-card lg:grid-cols-3">
      <section className="min-w-0 p-5 sm:p-6 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <h2 className="text-lg font-bold text-foreground">การเติบโตของช่อง</h2>
          <div className="flex flex-wrap gap-1" role="group" aria-label="เลือกสถิติ">
            {(Object.keys(tabs) as Metric[]).map(key => (
              <button key={key} aria-pressed={activeTab === key} onClick={() => setActiveTab(key)}
                className={`rounded-lg px-3 py-2 text-xs font-semibold ${activeTab === key ? "bg-action text-white" : "bg-muted text-muted-foreground"}`}>
                {tabs[key].label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">ยอดสะสม ณ วันที่มีการบันทึก · เวลาไทย (Asia/Bangkok)</p>
        <div className="h-72 w-full pt-4">
          {loading ? <p role="status">กำลังโหลด...</p> : !enoughData ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">ข้อมูลย้อนหลังไม่เพียงพอ</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={compact} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} width={65} domain={["auto", "auto"]} />
                <Tooltip content={<GrowthTooltip />} />
                <Area type="linear" dataKey={activeTab} stroke={config.color} fill={config.color} fillOpacity={0.12}
                  isAnimationActive={false} strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          ยอดวิวรวมแสดงเฉพาะวันที่บันทึกสถิติครบทุกคลิป ตัวเลขอาจล่าช้าหากคลิปยังไม่ได้อัปเดต
          วันที่ไม่มีข้อมูลจะแสดงเป็นช่องว่าง
        </p>
      </section>
      <section className="border-t border-border bg-muted/50 p-5 sm:p-6 lg:border-t-0 lg:border-l">
        <h2 className="text-lg font-bold text-foreground">{data?.summary.periodText ?? "สรุปการเติบโต"}</h2>
        <p className="mb-4 mt-1 text-xs text-muted-foreground">{data?.summary.comparisonText ?? "ข้อมูลย้อนหลังไม่เพียงพอ"}</p>
        <div className="space-y-3">
          {(Object.keys(tabs) as Metric[]).map(key => {
            const metric = data?.summary[key];
            return (
              <div key={key} className="flex items-center justify-between gap-3 border-b border-border py-4 last:border-0">
                <div>
                  <p className="text-sm font-semibold text-foreground">{tabs[key].label}</p>
                  <p className="text-[11px] text-muted-foreground">สะสมล่าสุดในช่วง: {metric?.current?.toLocaleString("th-TH") ?? "—"}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-foreground">{metric?.diff == null ? "ข้อมูลไม่เพียงพอ" : signed(metric.diff)}</p>
                  <p className={`text-xs ${metric?.percent == null ? "text-muted-foreground" : metric.percent >= 0 ? "text-success" : "text-destructive"}`}>
                    {metric?.percent == null ? "—" : `${signed(metric.percent)}%`}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          เปรียบเทียบวันแรกกับวันสุดท้ายที่มีข้อมูลในช่วงที่เลือก ({data?.coverage?.observedDays ?? points.length} วัน)
        </p>
      </section>
    </div>
  );
}
