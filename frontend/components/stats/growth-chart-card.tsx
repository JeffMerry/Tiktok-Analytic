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
  followers: { label: "ผู้ติดตาม", color: "#3b82f6" },
  views: { label: "ยอดวิว", color: "#06b6d4" },
  likes: { label: "ยอดไลก์", color: "#ec4899" },
  videoCount: { label: "จำนวนคลิป", color: "#8b5cf6" },
};
type Metric = keyof typeof tabs;
const compact = (value: number) => new Intl.NumberFormat("th-TH", { notation: "compact" }).format(value);
const signed = (value: number) => `${value > 0 ? "+" : ""}${value.toLocaleString("th-TH")}`;

function GrowthTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: GrowthPoint }[] }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="rounded-xl border border-zinc-700 bg-zinc-900 p-3 text-xs shadow-xl">
      <p className="mb-2 font-semibold text-white">{point.fullLabel || point.label}</p>
      {(Object.keys(tabs) as Metric[]).map(key => (
        <p key={key} className="flex justify-between gap-4 text-zinc-300">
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
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <section className="rounded-2xl border border-zinc-800 bg-[#10131a] p-5 shadow-xl sm:p-6 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <h2 className="text-lg font-bold text-white">การเติบโตของช่อง</h2>
          <div className="flex flex-wrap gap-1" role="group" aria-label="เลือกสถิติ">
            {(Object.keys(tabs) as Metric[]).map(key => (
              <button key={key} aria-pressed={activeTab === key} onClick={() => setActiveTab(key)}
                className={`rounded-lg px-3 py-2 text-xs font-semibold ${activeTab === key ? "bg-blue-600 text-white" : "bg-zinc-900 text-zinc-400"}`}>
                {tabs[key].label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-3 text-xs text-zinc-400">ยอดสะสม ณ วันที่มีการบันทึก · เวลาไทย (Asia/Bangkok)</p>
        <div className="h-72 w-full pt-4">
          {loading ? <p role="status">กำลังโหลด...</p> : !enoughData ? (
            <div className="flex h-full items-center justify-center text-sm text-zinc-400">ข้อมูลย้อนหลังไม่เพียงพอ</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
                <XAxis dataKey="label" stroke="#71717a" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={compact} stroke="#71717a" tick={{ fontSize: 11 }} width={65} domain={["auto", "auto"]} />
                <Tooltip content={<GrowthTooltip />} />
                <Area type="linear" dataKey={activeTab} stroke={config.color} fill={config.color} fillOpacity={0.12}
                  strokeWidth={2} dot={{ r: 3 }} connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-zinc-500">
          ยอดวิวรวม snapshot ล่าสุดของแต่ละคลิป ณ วันนั้น แสดงเฉพาะวันที่ข้อมูลคลิปครบตามจำนวนที่ช่องรายงาน
          คลิปที่ไม่ได้ sync อาจมีตัวเลขล่าช้า วันขาดหายไม่มีการเติมข้อมูลสมมติ
        </p>
      </section>
      <section className="rounded-2xl border border-zinc-800 bg-[#10131a] p-5 shadow-xl sm:p-6">
        <h2 className="text-lg font-bold text-white">{data?.summary.periodText ?? "สรุปการเติบโต"}</h2>
        <p className="mb-4 mt-1 text-xs text-zinc-400">{data?.summary.comparisonText ?? "ข้อมูลย้อนหลังไม่เพียงพอ"}</p>
        <div className="space-y-3">
          {(Object.keys(tabs) as Metric[]).map(key => {
            const metric = data?.summary[key];
            return (
              <div key={key} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                <div>
                  <p className="text-sm font-semibold text-white">{tabs[key].label}</p>
                  <p className="text-[11px] text-zinc-500">สะสมล่าสุดในช่วง: {metric?.current?.toLocaleString("th-TH") ?? "—"}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-white">{metric?.diff == null ? "ข้อมูลไม่เพียงพอ" : signed(metric.diff)}</p>
                  <p className={`text-xs ${metric?.percent == null ? "text-zinc-500" : metric.percent >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                    {metric?.percent == null ? "—" : `${signed(metric.percent)}%`}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-zinc-500">
          เปรียบเทียบวันแรกกับวันสุดท้ายที่มีข้อมูลในช่วงที่เลือก ({data?.coverage?.observedDays ?? points.length} วัน)
        </p>
      </section>
    </div>
  );
}
