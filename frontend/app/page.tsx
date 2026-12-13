"use client";

import { useEffect, useState, useCallback, useRef} from "react";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { StatCardsGrid, ChannelOverviewData } from "@/components/stats/stat-cards-grid";
import { GrowthChartCard, GrowthData } from "@/components/stats/growth-chart-card";
import { TopVideosCard, TopVideoItem } from "@/components/stats/top-videos-card";
import { QuickBenchmarksCard } from "@/components/stats/quick-benchmarks-card";
import { InteractionBreakdownCard } from "@/components/stats/interaction-breakdown-card";
import { API_BASE_URL } from "@/lib/config";
import { SyncStatusCard, ChannelSyncStatus } from "@/components/sync-status-card";
import { AdminSyncDialog } from "@/components/admin-sync-dialog";
import { canSendAdminToken } from "@/lib/admin-auth";

function formatNumber(num: number): string {
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toString();
}

export default function Page() {
  const [data, setData] = useState<ChannelOverviewData | null>(null);
  const [growthData, setGrowthData] = useState<GrowthData | null>(null);
  const [topVideos, setTopVideos] = useState<TopVideoItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [refreshSuccess, setRefreshSuccess] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<ChannelSyncStatus | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  
  const [selectedPeriod, setSelectedPeriod] = useState("30d");
  const requestId = useRef(0);
  const adminToken = useRef("");
  const [hasAdminToken, setHasAdminToken] = useState(false);
  const [authorizeOpen, setAuthorizeOpen] = useState(false);

  const fetchAnalytics = useCallback(async (isManualRefresh = false, signal?: AbortSignal) => {
    const currentRequest = ++requestId.current;
    try {
      if (isManualRefresh) {
        if (!canSendAdminToken(API_BASE_URL, window.location.origin)) throw new Error("ต้องตั้งค่าเว็บไซต์และ API เป็น HTTPS ก่อนส่งรหัสผู้ดูแล");
        setIsRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      let manualSucceeded = false;

      // หากเป็นการรีเฟรชข้อมูลแบบกดเอง (Manual Refresh)
      // ให้สั่งยิง API สแครปข้อมูลสดล่าสุดจาก TikTok เข้า Database ก่อน
      if (isManualRefresh) {
        setRefreshSuccess(false);
        setSyncNotice(null);
        try {
          const trackRes = await fetch(`${API_BASE_URL}/track/jjayallday`, {
            method: "POST", signal, headers: { Authorization: `Bearer ${adminToken.current}` },
          });
          const result = await trackRes.json();
          if (signal?.aborted || currentRequest !== requestId.current) return;
          if (trackRes.status === 401 || trackRes.status === 403) {
            adminToken.current = "";
            setHasAdminToken(false);
            setAuthorizeOpen(true);
          }
          manualSucceeded = trackRes.ok && result.run?.status === "succeeded";
          if (!manualSucceeded && !result.accepted) setSyncNotice(result.message || "Sync ข้อมูลไม่ครบ กรุณาตรวจสถานะด้านล่าง");
        } catch {
          if (signal?.aborted || currentRequest !== requestId.current) return;
          setSyncNotice("ยังยืนยันผลการ sync ไม่ได้ กำลังอ่านสถานะที่บันทึกไว้");
        }
      }
      const days = Number.parseInt(selectedPeriod, 10);
      const [channelRes, videosRes, growthRes, statusRes] = await Promise.all([
        fetch(`${API_BASE_URL}/analytics/channel/jjayallday?days=${days}`, { signal }),
        fetch(`${API_BASE_URL}/analytics/videos/jjayallday?sortBy=views_count&order=DESC&limit=5`, { signal }),
        fetch(`${API_BASE_URL}/analytics/growth/jjayallday?days=${days}`, { signal }),
        fetch(`${API_BASE_URL}/sync/jjayallday`, { signal }),
      ]);

      if (signal?.aborted || currentRequest !== requestId.current) return;
      if (!growthRes.ok || !videosRes.ok) throw new Error("ไม่สามารถโหลดข้อมูลวิเคราะห์ได้ครบ กรุณาลองอีกครั้ง");
      if (!channelRes.ok) {
        throw new Error("ไม่สามารถดึงข้อมูลจากระบบได้");
      }

      const [channelResult, videosResult, growthResult, statusResult] = await Promise.all([
        channelRes.json(), videosRes.json(), growthRes.json(), statusRes.ok ? statusRes.json() : null,
      ]);
      if (signal?.aborted || currentRequest !== requestId.current) return;
      if (!growthResult.data || !Array.isArray(videosResult.data)) throw new Error("ข้อมูลวิเคราะห์ไม่ครบถ้วน");
      if (channelResult.data) {
        setData(channelResult.data);
      } else {
        throw new Error(channelResult.message || "ไม่พบข้อมูลในระบบ");
      }

      if (videosRes.ok) {
        if (videosResult.data && Array.isArray(videosResult.data)) {
          const mapped: TopVideoItem[] = videosResult.data.map((video: import("@/src/services/api").VideoItem, index: number) => {
            const views = Number(video.views_count || 0);
            const likes = Number(video.likes_count || 0)
            const comments = Number(video.comments_count || 0);
            const shares = Number(video.shares_count || 0);
            const er = Number(video.engagement_rate || 0);

            const postedDate = video.posted_at ? new Date(video.posted_at) : new Date();
            const dateFormatted = postedDate.toLocaleDateString("en-US", {
              timeZone: "Asia/Bangkok",
              month: "short",
              day: "numeric",
              year: "numeric",
            });
            const timeFormatted = postedDate.toLocaleTimeString("en-US", {
              timeZone: "Asia/Bangkok",
              hour: "numeric",
              minute: "2-digit",
              hour12: true,
            });

            const durSec = typeof video.duration === "number" ? video.duration : parseInt(video.duration) || 0;
            const durMins = Math.floor(durSec / 60);
             const durRemSec = durSec % 60;
            const durationFormatted = `${durMins.toString().padStart(2, "0")}:${durRemSec.toString().padStart(2, "0")}`;
            return {
              id: video.tiktok_video_id || String(index + 1),
              rank: index + 1,
              title: video.caption || "Untitled Video",
              thumbnail: video.cover_url || `https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=200&h=350&q=80`,
              duration: durationFormatted !== "00:00" ? durationFormatted : "01:00",
              date: dateFormatted,
              postedTime: timeFormatted,
              views: views,
              viewsFormatted: formatNumber(views),
              likes: formatNumber(likes),
              comments: formatNumber(comments),
              shares: formatNumber(shares),
              engagementRate: `${er.toFixed(2)}%`,
            };
          });
          setTopVideos(mapped);
        }
      }

      if (growthRes.ok) {
        if (growthResult.data) {
          setGrowthData(growthResult.data);
        }
      }

      setSyncStatus(statusResult?.data ?? null);
      if (!statusRes.ok) setSyncNotice("ตรวจสถานะ sync ไม่สำเร็จ กรุณาตรวจ migration ของฐานข้อมูล");

       if (isManualRefresh && manualSucceeded) {
        setRefreshSuccess(true);
        setTimeout(() => setRefreshSuccess(false), 2000);
      }

    }catch (err: unknown) {
      if (signal?.aborted || currentRequest !== requestId.current) return;
      setError((err instanceof Error ? err.message : "") || "เกิดข้อผิดพลาดในการโหลดข้อมูล");
    } finally {
      if (!signal?.aborted && currentRequest === requestId.current) {
        setLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [selectedPeriod]);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void fetchAnalytics(false, controller.signal);
    });
    return () => controller.abort();
  }, [fetchAnalytics]);

  // Poll status without triggering upstream requests. Refresh charts when an active run ends.
  useEffect(() => {
    const controller = new AbortController();
    const wasRunning = syncStatus?.running ?? false;
    const lastFinishedAt = syncStatus?.latestRun?.finished_at ?? null;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/sync/jjayallday`, { signal: controller.signal });
        if (!response.ok) return;
        const result: { data: ChannelSyncStatus } = await response.json();
        if (controller.signal.aborted) return;
        setSyncStatus(result.data);
        if (wasRunning && !result.data.running || lastFinishedAt !== (result.data.latestRun?.finished_at ?? null)) void fetchAnalytics();
      } catch { /* Preserve the last known status during a temporary connection failure. */ }
    }, wasRunning ? 3000 : 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [syncStatus?.running, syncStatus?.latestRun?.finished_at, fetchAnalytics]);

  const handlePeriodChange = (period: string) => {
    setSelectedPeriod(period);
  };

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <Topbar>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-balance">
              Overview
            </h1>
            <p className="text-sm text-muted-foreground">
              ยอดสะสมปัจจุบัน · เปรียบเทียบตามช่วงวันที่เลือก (เวลาไทย)
            </p>
          </div>
        </Topbar>
        <main className="flex-1 space-y-6 px-4 py-5 sm:px-6 lg:px-8 pb-24 lg:pb-8">
          {loading && (
            <div className="flex h-40 items-center justify-center text-muted-foreground text-sm">
              <span className="animate-pulse">กำลังโหลดข้อมูล...</span>
            </div>
          )}
          {error && (
            <div className="rounded-lg bg-destructive/10 p-4 text-destructive">
              {error}
            </div>
          )}
          {syncNotice && <p role="status" className="rounded-lg border border-amber-500/30 p-3 text-sm text-amber-400">{syncNotice}</p>}
          {!loading && data && (
            <div className="space-y-6">
              <SyncStatusCard status={syncStatus} />
              <StatCardsGrid
                data={data}
                selectedPeriod={selectedPeriod}
                onPeriodChange={handlePeriodChange}
                isRefreshing={isRefreshing || syncStatus?.running === true}
                refreshSuccess={refreshSuccess}
                onRefresh={() => adminToken.current ? void fetchAnalytics(true) : setAuthorizeOpen(true)}
              />
              {hasAdminToken && <button type="button" onClick={() => { adminToken.current = ""; setHasAdminToken(false); setSyncNotice("ล้างรหัสผู้ดูแลจากแท็บนี้แล้ว"); }} className="text-xs text-zinc-500 hover:text-zinc-300">ล้างรหัสผู้ดูแลจากแท็บนี้</button>}
              
              {/* Channel Growth Chart & 30-Day Growth Summary */}
              <GrowthChartCard data={growthData} />

              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
                <TopVideosCard videos={topVideos} />
                <div className="space-y-6">
                  <InteractionBreakdownCard
                    data={{
                      totalLikes: data.metrics.totalLikes,
                      totalComments: data.metrics.totalComments || 0,
                      totalShares: data.metrics.totalShares || 0,
                      engagementRate: data.metrics.avgEngagementRate || 0,
                    }}
                  />
                  <QuickBenchmarksCard
                    data={{
                      avgViews: data.metrics.avgViewsPerVideo || 0,
                      avgLikes: Math.round(data.metrics.totalLikes / (data.metrics.totalVideosTracked || 1)),
                      avgComments: Math.round((data.metrics.totalComments || 0) / (data.metrics.totalVideosTracked || 1)),
                      avgShares: Math.round((data.metrics.totalShares || 0) / (data.metrics.totalVideosTracked || 1)),
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
      {authorizeOpen && <AdminSyncDialog onClose={() => setAuthorizeOpen(false)} onAuthorize={token => {
        adminToken.current = token;
        setHasAdminToken(true);
        setAuthorizeOpen(false);
        void fetchAnalytics(true);
      }} />}
    </div>
  );
}
