"use client";

import React from "react";
import { Users } from "lucide-react";
import { BaseStatCard } from "./base-stat-card";

export function FollowersCard({
  followers,
  change = null,
  comparisonText,
  fromValueText,
  sparklineData,
}: {
  followers: number;
  change?: number | null;
  comparisonText?: string;
  fromValueText?: string;
  sparklineData?: number[];
}) {
  return (
    <BaseStatCard
      title="ผู้ติดตาม"
      value={followers}
      change={change}
      comparisonText={comparisonText}
      fromValueText={fromValueText}
      sparklineData={sparklineData}
      icon={Users}
      sparklineColor="var(--chart-2)"
    />
  );
}
