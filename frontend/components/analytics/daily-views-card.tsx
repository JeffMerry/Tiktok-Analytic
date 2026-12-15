"use client";

import React, { useMemo } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
  LabelList,
} from "recharts";

export interface DayStatItem {
  dayIndex: number;
  dayName: string;
  dayNameTH: string;
  dayShortTH: string;
  videoCount: number;
  avgViews: number;
  avgLikes: number;
  avgEngagement: number;
}

interface DailyViewsCardProps {
  data?: DayStatItem[];
}

function formatCompact(num: number): string {
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toLocaleString();
}

function CustomBarLabel(props: { x?: number | string; y?: number | string; width?: number | string; value?: number | string }) {
  const { x, y, width, value } = props;
  if (value === undefined || Number(value) <= 0) return null;
  return (
    <text
      x={Number(x ?? 0) + Number(width ?? 0) / 2}
      y={Number(y ?? 0) - 8}
      fill="var(--foreground)"
      textAnchor="middle"
      fontSize={11}
      fontWeight="bold"
    >
      {formatCompact(Number(value))}
    </text>
  );
}

export function DailyViewsCard({ data }: DailyViewsCardProps) {
  const chartData = useMemo(() => data ?? [], [data]);

  const maxViewVal = useMemo(
    () => Math.max(...chartData.map((d) => d.avgViews), 1),
    [chartData]
  );

  return (
    <div className="w-full bg-card border border-border/80 rounded-2xl p-5 sm:p-6 text-foreground shadow-none flex flex-col justify-between">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              ยอดวิวเฉลี่ยรายวัน (จันทร์ - อาทิตย์)
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              เปรียบเทียบยอดวิวเฉลี่ยในแต่ละวันของสัปดาห์
            </p>
          </div>
        </div>


      </div>

      {/* Bar Chart */}
      <div className="w-full h-72 pt-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 20, right: 10, left: -15, bottom: 0 }}
          >

            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--border)"
              vertical={false}
            />

            <XAxis
              dataKey="dayShortTH"
              stroke="var(--muted-foreground)"
              tick={{ fill: "var(--muted-foreground)", fontSize: 12, fontWeight: 500 }}
              axisLine={{ stroke: "var(--border)" }}
              tickLine={false}
            />

            <YAxis
              stroke="var(--muted-foreground)"
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => formatCompact(v)}
            />

            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const item = payload[0].payload;
                  return (
                    <div className="bg-muted/95 border border-border/80 text-xs p-3 rounded-xl shadow-none backdrop-blur-md min-w-[140px]">
                      <div className="font-bold text-foreground border-b border-border pb-1 mb-1.5">
                        วัน{item.dayShortTH}
                      </div>
                      <div className="text-primary font-semibold">
                        ยอดวิวเฉลี่ย: {Number(item.avgViews).toLocaleString()}
                      </div>
                      <div className="text-muted-foreground text-[11px] mt-0.5">
                        จำนวนคลิป: {item.videoCount} คลิป
                      </div>
                    </div>
                  );
                }
                return null;
              }}
            />

            <Bar
              isAnimationActive={false}
              dataKey="avgViews"
              radius={[8, 8, 0, 0]}
              maxBarSize={48}
            >
              <LabelList dataKey="avgViews" content={<CustomBarLabel />} />
              {chartData.map((entry, index) => {
                const isMax = entry.avgViews === maxViewVal && maxViewVal > 0;
                return (
                  <Cell
                    key={`day-bar-${index}`}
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
