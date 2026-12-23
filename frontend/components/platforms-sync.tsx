"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, RotateCw } from "lucide-react";
import { AdminSyncDialog } from "@/components/admin-sync-dialog";
import { SyncStatusCard, type ChannelSyncStatus } from "@/components/sync-status-card";
import { canSendAdminToken } from "@/lib/admin-auth";
import { API_BASE_URL } from "@/lib/config";
import { PLATFORM_LABELS } from "@/lib/platforms";

export interface SyncTarget { platform: string; handle: string }

const key = (target: SyncTarget) => `${target.platform}:${target.handle}`;
const statusUrl = (target: SyncTarget) => `${API_BASE_URL}/sync/${target.platform}/${encodeURIComponent(target.handle)}`;

/** Reads every account's sync status; polls quickly while a sync runs and reloads the page once it ends. */
function useSyncStatus(targets: SyncTarget[]) {
  const router = useRouter();
  const [statuses, setStatuses] = useState<Record<string, ChannelSyncStatus | null>>({});
  const running = Object.values(statuses).some(status => status?.running);
  const wasRunning = useRef(false);
  const read = useCallback(async (signal?: AbortSignal) => {
    const entries = await Promise.all(targets.map(async target => {
      try {
        const response = await fetch(statusUrl(target), { signal, cache: "no-store" });
        return [key(target), response.ok ? (await response.json() as { data: ChannelSyncStatus }).data : null] as const;
      } catch { return [key(target), null] as const; }
    }));
    if (!signal?.aborted) setStatuses(Object.fromEntries(entries));
  }, [targets]);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) void read(controller.signal); });
    const timer = setInterval(() => void read(controller.signal), running ? 3000 : 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [read, running]);

  useEffect(() => {
    // A sync that just finished wrote new numbers: read the page's data again.
    if (wasRunning.current && !running) router.refresh();
    wasRunning.current = running;
  }, [running, router]);

  return { statuses, running, read };
}

/** The "update data" button and, below the report, each account's latest sync. One admin code starts every account. */
export function PlatformsSync({ targets, placement }: { targets: SyncTarget[]; placement: "button" | "status" }) {
  return placement === "button" ? <SyncButton targets={targets} /> : <SyncStatusList targets={targets} />;
}

function SyncButton({ targets }: { targets: SyncTarget[] }) {
  const { running, read } = useSyncStatus(targets);
  const token = useRef("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const start = async () => {
    if (!canSendAdminToken(API_BASE_URL, window.location.origin)) {
      setNotice("ต้องตั้งค่าเว็บไซต์และ API เป็น HTTPS ก่อนส่งรหัสผู้ดูแล");
      return;
    }
    setBusy(true); setDone(false); setNotice(null);
    const results = await Promise.all(targets.map(async target => {
      try {
        const response = await fetch(`${API_BASE_URL}/track/${target.platform}/${encodeURIComponent(target.handle)}`, {
          method: "POST", headers: { Authorization: `Bearer ${token.current}` },
        });
        return { target, status: response.status, ok: response.ok };
      } catch { return { target, status: 0, ok: false }; }
    }));
    setBusy(false);
    if (results.some(result => result.status === 401 || result.status === 403)) {
      token.current = "";
      setNotice("รหัสผู้ดูแลไม่ถูกต้อง");
      return;
    }
    const failed = results.filter(result => !result.ok && result.status !== 409);
    if (failed.length) setNotice(`เริ่มอัปเดตไม่สำเร็จ: ${failed.map(result => PLATFORM_LABELS[result.target.platform] ?? result.target.platform).join(", ")}`);
    else { setDone(true); setTimeout(() => setDone(false), 2000); }
    void read();
  };

  const working = busy || running;
  return <div className="flex items-center gap-2">
    {notice && <p role="status" className="hidden max-w-56 text-xs text-warning sm:block">{notice}</p>}
    <button type="button" disabled={working} aria-label={done ? "เริ่มอัปเดตแล้ว" : working ? "กำลังอัปเดต" : "อัปเดตข้อมูลทุกบัญชี"} onClick={() => token.current ? void start() : setAsking(true)}
      className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-3 sm:px-4 text-sm font-medium hover:bg-secondary disabled:opacity-60">
      {done ? <Check size={15} /> : <RotateCw size={15} className={working ? "animate-spin" : ""} />}
      <span className="hidden sm:inline">{done ? "เริ่มอัปเดตแล้ว" : working ? "กำลังอัปเดต…" : "อัปเดตข้อมูล"}</span>
    </button>
    {asking && <AdminSyncDialog onClose={() => setAsking(false)} onAuthorize={value => {
      token.current = value;
      setAsking(false);
      void start();
    }} />}
  </div>;
}

function SyncStatusList({ targets }: { targets: SyncTarget[] }) {
  const { statuses } = useSyncStatus(targets);
  return <section aria-labelledby="sync-status" className="rounded-3xl border border-border bg-card p-5 sm:p-6">
    <h2 id="sync-status" className="text-lg font-semibold">สถานะการอัปเดตข้อมูล</h2>
    <div className="mt-4 grid gap-x-8 gap-y-5 md:grid-cols-2">
      {targets.map(target => <div key={key(target)} className="min-w-0">
        <p className="mb-2 text-sm font-medium">{PLATFORM_LABELS[target.platform] ?? target.platform} <span className="text-muted-foreground">@{target.handle}</span></p>
        <SyncStatusCard status={statuses[key(target)] ?? null} />
      </div>)}
    </div>
  </section>;
}
