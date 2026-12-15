"use client";

import React, { useMemo } from "react";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";
import { Heart, MessageCircle, Share2 } from "lucide-react";

export interface InteractionBreakdownData {
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  engagementRate?: number;
}

function formatNumber(num: number): string {
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toLocaleString();
}

interface InteractionBreakdownCardProps {
  data?: InteractionBreakdownData;
}

export function InteractionBreakdownCard({ data }: InteractionBreakdownCardProps) {
  const likes = data?.totalLikes ?? 0;
  const comments = data?.totalComments ?? 0;
  const shares = data?.totalShares ?? 0;
  const engagementRate = data?.engagementRate ?? 0;

  const totalInteractions = useMemo(() => likes + comments + shares, [likes, comments, shares]);

  const chartData = useMemo(() => {
    return [
      { name: "ไลก์", value: likes, color: "var(--chart-3)", icon: Heart },         // Rose/Pink
      { name: "คอมเมนต์", value: comments, color: "var(--chart-1)", icon: MessageCircle }, // Sky Blue
      { name: "แชร์", value: shares, color: "var(--chart-2)", icon: Share2 },       // Purple
    ];
  }, [likes, comments, shares]);

  return (
    <div className="w-full bg-card border border-border/80 rounded-2xl p-5 text-foreground shadow-none">
      {/* Header */}
      <h3 className="text-base font-bold text-foreground tracking-wide mb-3">
        สัดส่วนการมีส่วนร่วม
      </h3>

      {/* Donut Chart & Breakdown Stats */}
      <div className="flex flex-col min-[1600px]:flex-row items-center justify-between gap-6 py-2">
        {/* Donut Chart with Center Engagement Rate */}
        <div className="relative w-44 h-44 shrink-0 flex items-center justify-center">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={chartData}
                cx="50%"
                cy="50%"
                innerRadius={52}
                outerRadius={72}
                paddingAngle={4}
                dataKey="value"
                isAnimationActive={false}
                stroke="none"
              >
                {chartData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const item = payload[0];
                    const percent = totalInteractions > 0 
                      ? ((Number(item.value) / totalInteractions) * 100).toFixed(1) 
                      : "0";
                    return (
                      <div className="bg-muted border border-border text-xs px-3 py-1.5 rounded-lg shadow-none text-foreground">
                        <span className="font-semibold" style={{ color: item.payload.color }}>
                          {item.name}:
                        </span>{" "}
                        {formatNumber(Number(item.value))} ({percent}%)
                      </div>
                    );
                  }
                  return null;
                }}
              />
            </PieChart>
          </ResponsiveContainer>

          {/* Center Label (Engagement Rate %) */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="font-display text-xl sm:text-2xl font-extrabold text-foreground tracking-tight">
              {engagementRate.toFixed(2)}%
            </span>
            <span className="text-[10px] text-muted-foreground font-medium -mt-0.5">
              Engagement Rate
            </span>
          </div>
        </div>

        {/* Legend List (Right side) */}
        <div className="flex-1 w-full space-y-3">
          {chartData.map((item) => {
            const percentage = totalInteractions > 0 
              ? ((item.value / totalInteractions) * 100).toFixed(1) 
              : "0";
            const Icon = item.icon;

            return (
              <div
                key={item.name}
                className="flex items-center justify-between p-2 rounded-xl transition-colors hover:bg-muted/40"
              >
                <div className="flex items-center gap-3">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                    style={{ backgroundColor: `color-mix(in srgb, ${item.color} 14%, transparent)` }}
                  >
                    <Icon className="w-4 h-4 fill-current" style={{ color: item.color }} />
                  </div>
                  <span className="text-sm font-semibold text-foreground">
                    {item.name}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-sm sm:text-base font-bold text-foreground">
                    {percentage}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
