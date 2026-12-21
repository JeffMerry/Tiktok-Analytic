"use client";

import { useEffect, useState, useCallback, useRef} from "react";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { API_BASE_URL, IS_STAGING_V2 } from "@/lib/config";
import { SyncStatusCard, ChannelSyncStatus } from "@/components/sync-status-card";
import { AdminSyncDialog } from "@/components/admin-sync-dialog";
import { OverviewDashboard, OverviewReport } from "@/components/overview-dashboard";
import { canSendAdminToken } from "@/lib/admin-auth";
import { assertV2 } from "@/src/services/api";
import { LoadError } from "@/components/load-error";
import { DashboardPlatformSwitch } from "@/components/dashboard-platform-switch";

const STATUS_UNAVAILABLE_NOTICE = "อ่านสถานะการอัปเดตไม่ได้ ข้อมูลรายงานยังแสดงได้ตามปกติ";

export function TikTokDashboard({ collectorPreview = false, analyticsPreview = false, showYouTubeSwitch = false }: {
  collectorPreview?: boolean;
  analyticsPreview?: boolean;
  showYouTubeSwitch?: boolean;
}) {
  const syncStatusUrl = analyticsPreview ? "/api/analytics-preview/sync" : `${API_BASE_URL}/sync/jjayallday`;
  const canRequestSync = !analyticsPreview && !IS_STAGING_V2;
  const [data, setData] = useState<OverviewReport | null>(null);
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
      if (isManualRefresh && canRequestSync) {
        if (!canSendAdminToken(API_BASE_URL, window.location.origin)) throw new Error("ต้องตั้งค่าเว็บไซต์และ API เป็น HTTPS ก่อนส่งรหัสผู้ดูแล");
        setIsRefreshing(true);
      } else {
        setLoading(true);
      }
      let manualSucceeded = false;

      // หากเป็นการรีเฟรชข้อมูลแบบกดเอง (Manual Refresh)
      // ให้สั่งยิง API สแครปข้อมูลสดล่าสุดจาก TikTok เข้า Database ก่อน
      if (isManualRefresh && canRequestSync) {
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
      const overviewUrl = analyticsPreview ? "/api/analytics-preview/overview" : `${API_BASE_URL}/analytics/overview/jjayallday`;
      const [channelRes, statusResult] = await Promise.all([
        fetch(`${overviewUrl}?days=${days}`, { signal }),
        fetch(syncStatusUrl, { signal })
          .then(response => response.ok ? response.json() : null).catch(() => null),
      ]);
      const channelResult = await channelRes.json();
      if (signal?.aborted || currentRequest !== requestId.current) return;
      if (!channelRes.ok || !channelResult.data?.period || !channelResult.data?.quality) {
        throw new Error(channelResult.message || "ข้อมูลภาพรวมไม่ครบ กรุณาลองโหลดใหม่");
      }
      assertV2(channelResult);
      setData(channelResult.data);
      setError(null);

      setSyncStatus(statusResult?.data ?? null);
      setSyncNotice(current => !statusResult ? STATUS_UNAVAILABLE_NOTICE
        : current === STATUS_UNAVAILABLE_NOTICE ? null : current);

       if (isManualRefresh && manualSucceeded) {
        setRefreshSuccess(true);
        setTimeout(() => setRefreshSuccess(false), 2000);
      }

    }catch {
      if (signal?.aborted || currentRequest !== requestId.current) return;
      setError(`โหลดรายงาน ${Number.parseInt(selectedPeriod, 10)} วันไม่สำเร็จ กรุณาลองใหม่`);
    } finally {
      if (!signal?.aborted && currentRequest === requestId.current) {
        setLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [analyticsPreview, canRequestSync, selectedPeriod, syncStatusUrl]);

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
        const response = await fetch(syncStatusUrl, { signal: controller.signal });
        if (!response.ok) return;
        const result: { data: ChannelSyncStatus } = await response.json();
        if (controller.signal.aborted) return;
        setSyncStatus(result.data);
        if (wasRunning && !result.data.running || lastFinishedAt !== (result.data.latestRun?.finished_at ?? null)) void fetchAnalytics();
      } catch { /* Preserve the last known status during a temporary connection failure. */ }
    }, wasRunning ? 3000 : 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [syncStatus?.running, syncStatus?.latestRun?.finished_at, fetchAnalytics, syncStatusUrl]);

  const handlePeriodChange = (period: string) => {
    if (period === selectedPeriod) return;
    setLoading(true);
    setError(null);
    setSelectedPeriod(period);
  };

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <Topbar rightContent={collectorPreview || showYouTubeSwitch ? <DashboardPlatformSwitch selected="tiktok" /> : undefined}>
          <div>
            <h1 className="page-title">
              ภาพรวมช่อง
            </h1>
          </div>
        </Topbar>
        <main id="main-content" tabIndex={-1} className="flex-1 space-y-7 px-4 py-7 sm:px-6 lg:px-10 pb-24 lg:pb-8">
          {loading && !data && (
            <div role="status" className="flex h-40 items-center justify-center text-muted-foreground text-sm">
              กำลังโหลดรายงาน…
            </div>
          )}
          {error && (
            <LoadError message={data ? `${error} ข้อมูลที่แสดงยังเป็นรายงาน ${data.days} วันเดิม` : error}
              onRetry={() => void fetchAnalytics()} retrying={loading} />
          )}
          {syncNotice && <p role="status" className="rounded-lg border border-amber-500/30 p-3 text-sm text-warning">{syncNotice}</p>}
          {data && (
            <div className="space-y-6">
              <OverviewDashboard data={data} selectedPeriod={selectedPeriod} onPeriodChange={handlePeriodChange}
                isLoading={loading} isRefreshing={isRefreshing || syncStatus?.running === true} refreshSuccess={refreshSuccess}
                showPartialFollowers={collectorPreview}
                onRefresh={() => !canRequestSync ? void fetchAnalytics(false) : adminToken.current ? void fetchAnalytics(true) : setAuthorizeOpen(true)} />
              <SyncStatusCard status={syncStatus} />
              {hasAdminToken && <button type="button" onClick={() => { adminToken.current = ""; setHasAdminToken(false); }} className="text-xs text-muted-foreground">ล้างรหัสผู้ดูแลจากแท็บนี้</button>}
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
