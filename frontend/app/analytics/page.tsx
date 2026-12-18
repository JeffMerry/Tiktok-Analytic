"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { DailyViewsCard, DayStatItem } from "@/components/analytics/daily-views-card";
import { HourlyViewsCard, HourStatItem } from "@/components/analytics/hourly-views-card";
import { TimeSlotsHeatmapCard, HeatmapDayRow } from "@/components/analytics/time-slots-heatmap-card";
import { API_BASE_URL, IS_STAGING_V2 } from "@/lib/config";
import { LoadError } from "@/components/load-error";

import { assertV2 } from "@/src/services/api";
import { type Metric, formatMetric } from "@/lib/metrics";
interface ObservedSlot { slot: string; videoCount: number; avgViews: Metric }
interface AnalyticsResponseData {
  recommendation: {
    bestDay: string;
    bestHour: string;
    avgViews: number;
    avgEngagement: number;
    videoCount: number;
  } | null;
  byDay: DayStatItem[];
  byHour: HourStatItem[];
  heatmap?: HeatmapDayRow[];
}

function formatNumber(num: number): string {
  return num.toLocaleString();
}

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsResponseData | null>(null);
  const [slots, setSlots] = useState<ObservedSlot[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAnalytics = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/analytics/best-time/jjayallday`, { signal });
      if (!response.ok) throw new Error("Analytics unavailable");
      const result = await response.json();
      if (!result.data) throw new Error("Invalid analytics response");
      if (signal?.aborted) return;
      assertV2(result);
      if (IS_STAGING_V2 && Array.isArray(result.data.slots)) {
        if (!Array.isArray(result.data.slots)) throw new Error("Invalid v2 slots");
        setSlots(result.data.slots);
        setData(null);
      } else {setData(result.data);setSlots(null);}
      setError(null);
    } catch {
      if (!signal?.aborted) setError("โหลดสถิติช่วงเวลาโพสต์ไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) void fetchAnalytics(controller.signal); });
    return () => controller.abort();
  }, [fetchAnalytics]);

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <Topbar>
          <div className="flex items-center justify-between w-full">
            <div>
              <h1 className="page-title">
                วิเคราะห์ช่วงเวลาโพสต์
              </h1>
              <p className="text-xs text-muted-foreground">
                ดูว่าวันและเวลาโพสต์ใดได้ผลตอบรับดีจากคลิปที่ผ่านมา
              </p>
            </div>

            
          </div>
        </Topbar>

        <main id="main-content" tabIndex={-1} className="flex-1 space-y-7 px-4 py-7 sm:px-6 lg:px-10 pb-24 lg:pb-8">
          {data?.recommendation && (
            <section className="border-b border-border pb-6">
              <h2 className="text-sm font-medium text-muted-foreground">ช่วงที่ยอดวิวเฉลี่ยสูงสุด</h2>
              <p className="mt-2 text-xl font-semibold">
                {data.recommendation.bestDay} {data.recommendation.bestHour} น.
              </p>
              <p className="mt-2 text-sm text-muted-foreground">
                จาก {data.recommendation.videoCount} คลิปที่โพสต์ในช่วงนี้ ตามเวลาไทย
              </p>
              <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 text-sm">
                <div className="flex gap-2"><dt className="text-muted-foreground">ยอดวิวเฉลี่ย</dt><dd className="font-display font-semibold">{formatNumber(data.recommendation.avgViews)}</dd></div>
                <div className="flex gap-2"><dt className="text-muted-foreground">ER</dt><dd className="font-display font-semibold">{data.recommendation.avgEngagement}%</dd></div>
              </dl>
            </section>
          )}

          {loading && !data && !slots && (
            <div role="status" className="flex h-40 items-center justify-center text-muted-foreground text-sm">
              กำลังโหลดสถิติช่วงเวลาโพสต์…
            </div>
          )}

          {error && <LoadError message={error} onRetry={() => void fetchAnalytics()} retrying={loading} />}

          {IS_STAGING_V2 && slots && <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6">
            <h2 className="font-semibold">ผลตอบรับตามช่วงที่เผยแพร่</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">ใช้ยอดสะสมล่าสุดของคลิปที่ติดตาม • เวลาไทย • ไม่ได้ระบุช่วงที่ผู้ชมออนไลน์</p>
            {slots.length === 0 ? <p className="py-8 text-sm text-muted-foreground">ยังไม่มีคลิปที่ทราบเวลาเผยแพร่</p> : <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">จำนวนคลิปและยอดวิวเฉลี่ย แยกตามวันและชั่วโมง</caption><thead className="text-xs text-muted-foreground"><tr><th scope="col" className="py-3">วันและเวลา</th><th scope="col">จำนวนคลิป</th><th scope="col">ยอดวิวเฉลี่ย</th></tr></thead><tbody>{slots.map(item=>{
              const [day,hour]=item.slot.split(':').map(Number);
              return <tr key={item.slot} className="border-t border-border"><th scope="row" className="py-3 font-normal">{['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์'][day]} {String(hour).padStart(2,'0')}:00 น.</th><td>{formatMetric(item.videoCount)}</td><td className="font-display tabular-nums">{formatMetric(item.avgViews)}</td></tr>;
            })}</tbody></table></div>}
          </section>}
          {data && (
            <div className="space-y-6">
              {/* Row 1: 2-Column Grid (Daily Views Bar Chart + Hourly Views Bar Chart) */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-stretch">
                <DailyViewsCard data={data?.byDay} />
                <HourlyViewsCard data={data?.byHour} />
              </div>

              {/* Row 2: Full-Width Heatmap Matrix (7 Days x 24 Hours) */}
              <TimeSlotsHeatmapCard data={data?.heatmap} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
