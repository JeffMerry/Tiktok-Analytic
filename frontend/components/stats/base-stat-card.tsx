"use client";
import React from "react";
import { ArrowUp, ArrowDown } from "lucide-react";
import { type Metric, metricSign, formatMetric } from "@/lib/metrics";
import { cn } from "@/lib/utils";
export interface BaseStatCardProps {
 title: string; value: string | number; change?: Metric; comparisonText?: string; fromValueText?: string;
 sparklineData?: number[]; icon?: React.ElementType; iconBgColor?: string; iconColor?: string; sparklineColor?: string; className?: string;
 showChange?: boolean;
 loading?: boolean;
}
function MiniSparkline({ data = [], color }: { data?: number[]; color: string }) {
 if (data.length < 2) return null;
 const min = Math.min(...data), range = Math.max(...data) - min || 1;
 const points = data.map((n,i) => `${4+i/(data.length-1)*92},${32-(n-min)/range*26}`).join(" ");
 return <svg aria-hidden="true" viewBox="0 0 100 38" className="mt-2 h-8 w-20 max-w-full"><polyline points={points} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}
export function BaseStatCard({ title, value, change = null, comparisonText, fromValueText, sparklineData, icon: Icon, sparklineColor = "var(--chart-1)", className, showChange = true, loading = false }: BaseStatCardProps) {
 const formatted = typeof value === "number" ? value.toLocaleString("th-TH") : String(value);
 return <div aria-busy={loading} className={cn("metric-cell flex min-w-0 flex-col px-4 py-6 sm:px-6", className)}>
   <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground sm:text-sm">{Icon && <Icon size={16} aria-hidden="true"/>}{title}</div>
   <div className={cn("relative mt-3 font-display font-extrabold tracking-tight tabular-nums leading-tight", formatted.length > 10 ? "text-xl sm:text-2xl" : "text-2xl sm:text-[32px]")}>
     <span className={loading ? "invisible" : undefined} aria-hidden={loading}>{formatted}</span>
     {loading && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-24 max-w-full rounded bg-secondary" />}
   </div>
   {showChange && <div aria-hidden={loading} className={cn("mt-2 flex min-h-6 items-center gap-1 text-xs font-medium", loading && "invisible")}>
     {change !== null && <span className={cn("flex items-center gap-1",metricSign(change) >= 0 ? "text-success" : "text-destructive")}>
       {metricSign(change) >= 0 ? <ArrowUp size={13}/> : <ArrowDown size={13}/>}{metricSign(change) > 0 ? "+" : ""}{formatMetric(change)}%
     </span>}
   </div>}
   <MiniSparkline data={sparklineData} color={sparklineColor}/>
   <p aria-hidden={loading} className={cn("mt-3 text-xs leading-relaxed text-muted-foreground", loading && "invisible")}>{fromValueText || comparisonText || "ยอดสะสมปัจจุบัน"}</p>
 </div>;
}
