"use client";

import React from "react";
import { Heart } from "lucide-react";
import { BaseStatCard } from "./base-stat-card";

export function LikesCard({
  likes,
  change = null,
  comparisonText,
  fromValueText,
  sparklineData,
}: {
  likes: number;
  change?: number | null;
  comparisonText?: string;
  fromValueText?: string;
  sparklineData?: number[];
}) {
  return (
    <BaseStatCard
      title="ยอดไลก์รวม"
      value={likes}
      change={change}
      comparisonText={comparisonText}
      fromValueText={fromValueText}
      sparklineData={sparklineData}
      icon={Heart}
      sparklineColor="var(--chart-3)"
    />
  );
}
