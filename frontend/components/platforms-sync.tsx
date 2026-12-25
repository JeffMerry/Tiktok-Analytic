"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, RotateCw } from "lucide-react";
import { AdminSyncDialog } from "@/components/admin-sync-dialog";
import { FRESH_HOURS, HoneyCell, when } from "@/components/collection-status";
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
    if (failed.length) setNotice(`เริ่มเก็บข้อมูลไม่สำเร็จ: ${failed.map(result => PLATFORM_LABELS[result.target.platform] ?? result.target.platform).join(", ")}`);
    else { setDone(true); setTimeout(() => setDone(false), 2000); }
    void read();
  };

  const working = busy || running;
  return <div className="relative">
    {notice && <p role="status" className="absolute top-full right-0 mt-2 w-60 rounded-xl border border-border bg-popover p-3 text-xs leading-5 text-warning shadow-xl shadow-black/30">{notice}</p>}
    <button type="button" disabled={working} aria-label={done ? "เริ่มเก็บข้อมูลแล้ว" : working ? "ผึ้งกำลังเก็บข้อมูล" : "เก็บข้อมูลทุกบัญชีตอนนี้"} onClick={() => token.current ? void start() : setAsking(true)}
      className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl text-sm font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground disabled:opacity-60 sm:px-3.5">
      {done ? <Check size={15} /> : <RotateCw size={15} className={working ? "animate-spin" : ""} />}
      <span className="hidden sm:inline">{done ? "เริ่มเก็บข้อมูลแล้ว" : working ? "กำลังเก็บข้อมูล…" : "เก็บข้อมูลตอนนี้"}</span>
    </button>
    {asking && <AdminSyncDialog onClose={() => setAsking(false)} onAuthorize={value => {
      token.current = value;
      setAsking(false);
      void start();
    }} />}
  </div>;
}

/**
 * The collection at a glance: one line with the same honeycomb cells as the sidebar and when the bee last finished.
 * Each account's run details open below it on request; they are mostly for whoever runs the collection.
 */
function SyncStatusList({ targets }: { targets: SyncTarget[] }) {
  const { statuses, running } = useSyncStatus(targets);
  // The time the page opened is close enough to tell whether the last run counts as today's.
  const [now] = useState(() => new Date());
  const fresh = (target: SyncTarget) => {
    const last = statuses[key(target)]?.lastSuccessfulAt;
    return !!last && now.getTime() - Date.parse(last) < FRESH_HOURS * 3600_000;
  };
  const done = targets.filter(fresh).length;
  const latest = targets.map(target => statuses[key(target)]?.lastSuccessfulAt).filter((value): value is string => !!value).sort().at(-1);
  return <section aria-labelledby="sync-status">
    <h2 id="sync-status" className="sr-only">สถานะการเก็บข้อมูล</h2>
    <details className="group">
      <summary className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span aria-hidden="true" className="flex -space-x-0.5">
          {targets.map(target => <HoneyCell key={key(target)} platform={target.platform} fresh={fresh(target)} running={statuses[key(target)]?.running ?? false} />)}
        </span>
        <span className="text-foreground">{running ? "ผึ้งกำลังเก็บข้อมูล" : done === targets.length ? `ผึ้งเก็บครบ ${targets.length} แพลตฟอร์ม` : `ผึ้งเก็บได้ ${done} จาก ${targets.length} แพลตฟอร์มในวันนี้`}</span>
        {latest && !running && <span className="text-muted-foreground">ล่าสุด {when(latest, now)}</span>}
        <span className="text-muted-foreground underline-offset-4 group-open:hidden hover:text-foreground hover:underline">ดูรายละเอียด</span>
        <span className="hidden text-muted-foreground underline-offset-4 group-open:inline hover:text-foreground hover:underline">ซ่อนรายละเอียด</span>
      </summary>
      <div className="mt-4 grid gap-x-10 gap-y-6 md:grid-cols-2">
        {targets.map(target => <div key={key(target)} className="min-w-0">
          <div className="mb-2 flex items-center gap-3">
            <HoneyCell size="lg" platform={target.platform} running={statuses[key(target)]?.running ?? false} fresh={fresh(target)} />
            <p className="min-w-0 text-sm font-medium">{PLATFORM_LABELS[target.platform] ?? target.platform}
              <span className="block truncate text-xs font-normal text-muted-foreground">@{target.handle}</span></p>
          </div>
          <SyncStatusCard status={statuses[key(target)] ?? null} />
        </div>)}
      </div>
    </details>
  </section>;
}
