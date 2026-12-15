"use client";

import React, { useState, useMemo } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
} from "recharts";

export interface HourStatItem {
  hour: number;
  label: string;
  shortLabel?: string;
  videoCount: number;
  avgViews: number;
  avgLikes: number;
  avgEngagement: number;
}

interface HourlyViewsCardProps {
  data?: HourStatItem[];
}

function formatCompact(num: number): string {
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toLocaleString();
}

export function HourlyViewsCard({ data }: HourlyViewsCardProps) {
  const [metricTab, setMetricTab] = useState<"views" | "engagement">("views");

  const chartData = useMemo(() => (data ?? []).map(d => ({ ...d, displayLabel: d.hour.toString().padStart(2, "0") })), [data]);

  const activeKey = metricTab === "views" ? "avgViews" : "avgEngagement";

  const maxVal = useMemo(
    () => Math.max(...chartData.map((d) => Number(d[activeKey])), 1),
    [chartData, activeKey]
  );


  return (
    <div className="w-full bg-card border border-border/80 rounded-2xl p-5 sm:p-6 text-foreground shadow-none flex flex-col justify-between">
      {/* Header with Switcher Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              ผลตอบรับตามชั่วโมงที่โพสต์
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              เปรียบเทียบค่าเฉลี่ยของคลิปที่โพสต์ในแต่ละชั่วโมง
            </p>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center bg-muted/90 border border-border/90 p-1 rounded-xl shrink-0 self-start sm:self-auto">
          <button
            aria-pressed={metricTab === "views"}
            onClick={() => setMetricTab("views")}
            className={`min-h-11 px-3 text-sm font-medium rounded-lg transition-colors ${
              metricTab === "views"
                ? "bg-action text-white font-bold shadow-none "
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            ยอดวิว
          </button>
          <button
            aria-pressed={metricTab === "engagement"}
            onClick={() => setMetricTab("engagement")}
            className={`min-h-11 px-3 text-sm font-medium rounded-lg transition-colors ${
              metricTab === "engagement"
                ? "bg-action text-white font-bold shadow-none "
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            การมีส่วนร่วม
          </button>
        </div>
      </div>

      {/* Bar Chart */}
      <div className="relative w-full h-72 pt-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 15, right: 5, left: -20, bottom: 0 }}
          >

            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--border)"
              vertical={false}
            />

            <XAxis
              dataKey="displayLabel"
              stroke="var(--muted-foreground)"
              tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
              axisLine={{ stroke: "var(--border)" }}
              tickLine={false}
              interval={1}
            />

            <YAxis
              stroke="var(--muted-foreground)"
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) =>
                metricTab === "views" ? formatCompact(v) : `${v}%`
              }
            />

            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const item = payload[0].payload;
                  return (
                    <div className="bg-muted/95 border border-border/80 text-xs p-3 rounded-xl shadow-none backdrop-blur-md min-w-[130px]">
                      <div className="font-bold text-foreground border-b border-border pb-1 mb-1.5">
                        เวลา {item.label} น.
                      </div>
                      <div className="text-primary font-semibold">
                        ยอดวิวเฉลี่ย: {Number(item.avgViews).toLocaleString()}
                      </div>
                      <div className="text-chart-4 font-semibold mt-0.5">
                        ER: {Number(item.avgEngagement).toFixed(2)}%
                      </div>
                    </div>
                  );
                }
                return null;
              }}
            />

            <Bar
              isAnimationActive={false}
              dataKey={activeKey}
              radius={[4, 4, 0, 0]}
              maxBarSize={20}
            >
              {chartData.map((entry, index) => {
                const isMax = Number(entry[activeKey]) === maxVal && maxVal > 0;
                return (
                  <Cell
                    key={`hour-bar-${index}`}
                    fill={isMax ? "var(--chart-1)" : "var(--chart-5)"}
                  />
                );
              })}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
