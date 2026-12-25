"use client";
import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { API_BASE_URL } from "@/lib/config";
import { useChannel } from "@/components/channel-switch";
import { channelQuery } from "@/lib/channel";
import { Skeleton } from "@/components/skeleton";
import { PlatformIcon } from "@/components/platform-icon";
import { PLATFORM_COLORS, PLATFORM_LABELS } from "@/lib/platforms";

interface CollectedAccount { platform: string; handle: string; last_success_at: string | null; latest_status: string | null; running: boolean }
interface Collection { accounts: CollectedAccount[]; nextRunAt: string | null }

export const FRESH_HOURS = 30; // A daily run that finished within this many hours counts as today's collection.
const BANGKOK = "Asia/Bangkok";
const dayKey = (date: Date) => date.toLocaleDateString("en-CA", { timeZone: BANGKOK });

/** "วันนี้ 00:12 น.", "เมื่อวาน 00:12 น.", "พรุ่งนี้ 00:05 น." or a short date, all in Bangkok time. */
export function when(value: string, now: Date) {
  const date = new Date(value);
  const time = date.toLocaleTimeString("th-TH", { timeZone: BANGKOK, hour: "2-digit", minute: "2-digit" });
  const offset = Math.round((Date.parse(dayKey(date)) - Date.parse(dayKey(now))) / 86400_000);
  const day = { [-1]: "เมื่อวาน", 0: "วันนี้", 1: "พรุ่งนี้" }[offset]
    ?? date.toLocaleDateString("th-TH", { timeZone: BANGKOK, day: "numeric", month: "short" });
  return `${day} ${time} น.`;
}

/**
 * A honeycomb cell for one platform: filled with the platform's colour once it was collected in the last day, half-filled
 * and pulsing while the bee is collecting, an empty outline otherwise. With a logo inside, it names the platform too.
 */
export function HoneyCell({ platform, fresh, running, size = "sm" }: { platform: string; fresh: boolean; running: boolean; size?: "xs" | "sm" | "lg" }) {
  const colour = PLATFORM_COLORS[platform] ?? "var(--honey)";
  return <span aria-hidden="true" className={`relative inline-flex shrink-0 items-center justify-center ${{ xs: "h-4 w-3.5", sm: "h-8 w-7", lg: "h-11 w-[38px]" }[size]}`}>
    <svg viewBox="0 0 28 32" className={`absolute inset-0 h-full w-full ${running ? "motion-safe:animate-pulse" : ""}`}>
      <path d="M14 1.5 26.5 8.75v14.5L14 30.5 1.5 23.25V8.75Z" strokeWidth="2" strokeLinejoin="round"
        fill={fresh || running ? colour : "transparent"} fillOpacity={running && !fresh ? 0.35 : 1}
        stroke={fresh ? colour : "var(--border)"} />
    </svg>
    {size === "lg" && <span className="relative"><PlatformIcon platform={platform} size={16} color={fresh ? "var(--card)" : colour} /></span>}
  </span>;
}

/** One honeycomb cell per platform in the sidebar, with its state for screen readers and on hover. */
function Cell({ account, now }: { account: CollectedAccount; now: Date }) {
  const label = PLATFORM_LABELS[account.platform] ?? account.platform;
  const fresh = !!account.last_success_at && now.getTime() - Date.parse(account.last_success_at) < FRESH_HOURS * 3600_000;
  const state = account.running ? "กำลังเก็บ" : fresh ? `เก็บแล้ว ${when(account.last_success_at!, now)}`
    : account.latest_status === "failed" ? "รอบล่าสุดเก็บไม่สำเร็จ" : "ยังไม่ได้เก็บในวันนี้";
  return <li title={`${label}: ${state}`} className="flex list-none">
    <span className="sr-only">{label}: {state}</span>
    <HoneyCell size="xs" platform={account.platform} fresh={fresh} running={account.running} />
  </li>;
}

/** The sidebar footer: when the bee last went out, which platforms it reached, and when it goes next. */
export function CollectionStatus() {
  const channel = useChannel();
  const [collection, setCollection] = useState<Collection | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const running = collection?.accounts.some(account => account.running) ?? false;

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/social/collection${channelQuery(channel, "?")}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json() as { data: Collection };
        setCollection(body.data); setFailed(false); setNow(new Date());
      } catch (error) { if (!controller.signal.aborted) { setFailed(true); console.error(error); } }
    };
    void load();
    const timer = window.setInterval(load, running ? 15_000 : 300_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [running, channel]);

  if (failed && !collection) return <p title="อ่านสถานะการเก็บข้อมูลไม่สำเร็จ" className="text-xs leading-5 text-muted-foreground">
    <span className="rail:sr-only">อ่านสถานะการเก็บข้อมูลไม่สำเร็จ ตรวจว่า backend ทำงานอยู่</span>
    <TriangleAlert size={18} aria-hidden="true" className="mx-auto hidden text-warning rail:block" />
  </p>;
  if (!collection) return <div className="space-y-2 rail:space-y-0">
    <p role="status" className="sr-only">กำลังอ่านสถานะการเก็บข้อมูล…</p>
    <div className="flex gap-1 rail:flex-col rail:items-center">{[0, 1, 2, 3].map(index => <Skeleton key={index} className="h-4 w-3.5" />)}</div>
    <div className="space-y-2 pt-1 rail:hidden"><Skeleton className="h-3 w-36" /><Skeleton className="h-3 w-32" /></div>
  </div>;

  const accounts = collection.accounts;
  const latest = accounts.map(account => account.last_success_at).filter((value): value is string => !!value).sort().at(-1);
  const fresh = accounts.filter(account => account.last_success_at && now.getTime() - Date.parse(account.last_success_at) < FRESH_HOURS * 3600_000).length;
  const complete = fresh === accounts.length;
  // Quiet while all is well; amber text only when a platform was missed.
  return <section aria-label="การเก็บข้อมูล" className="text-xs leading-5 text-muted-foreground">
    <ul aria-label="แต่ละแพลตฟอร์ม" className="flex gap-1 rail:flex-col rail:items-center">{accounts.map(account => <Cell key={`${account.platform}/${account.handle}`} account={account} now={now} />)}</ul>
    <div className="mt-2 rail:sr-only">
      {running ? <p className="text-foreground">ผึ้งกำลังเก็บข้อมูล…</p>
        : !latest ? <p>ยังไม่เคยเก็บข้อมูล</p>
          : complete ? <p>เก็บครบเมื่อ <span className="font-medium text-foreground">{when(latest, now)}</span></p>
            : <p className="font-medium text-warning">เก็บได้ {fresh} จาก {accounts.length} แพลตฟอร์ม</p>}
      {collection.nextRunAt && <p>รอบถัดไป {when(collection.nextRunAt, now)}</p>}
    </div>
  </section>;
}
