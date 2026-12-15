"use client";

import React from "react";
import { Play } from "lucide-react";
import { BaseStatCard } from "./base-stat-card";

export function ViewsCard({
  totalViews,
  change = null,
  comparisonText,
  fromValueText,
  sparklineData,
}: {
  totalViews: number;
  avgViews?: number;
  change?: number | null;
  comparisonText?: string;
  fromValueText?: string;
  sparklineData?: number[];
}) {
  return (
    <BaseStatCard
      title="ยอดวิวรวม"
      value={totalViews}
      change={change}
      comparisonText={comparisonText}
      fromValueText={fromValueText}
      sparklineData={sparklineData}
      icon={Play}
      sparklineColor="var(--chart-1)"
    />
  );
}
