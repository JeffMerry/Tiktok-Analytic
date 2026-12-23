"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { ClipDailyChart } from "@/components/clip-daily-chart";
import { Cover } from "@/components/cover";
import { LoadError } from "@/components/load-error";
import { Skeleton, SkeletonBars, SkeletonText } from "@/components/skeleton";
import { PlatformIcon } from "@/components/platform-icon";
import { type ClipDetail, type ClipDetailPost, formatTimes, getClip } from "@/lib/clips";
import { formatCompactMetric, percentMetric } from "@/lib/metrics";
import { PLATFORM_LABELS } from "@/lib/platforms";

const name = (platform: string) => PLATFORM_LABELS[platform] ?? platform;
const day = (value: string) => new Date(value).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" });
const clock = (value: string) => new Date(value).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" });
const count = (value: ClipDetailPost["views"]) => value === null ? null : formatCompactMetric(value);

/** What each row of the comparison shows; NULL means the platform does not report it. */
const ROWS: [label: string, read: (post: ClipDetailPost) => ReactNode][] = [
  ["วิว", post => count(post.views) && <strong className="font-display text-base font-semibold">{count(post.views)}</strong>],
  ["เทียบกับปกติ", post => post.ratio === null ? null : <span className={post.ratio >= 2 ? "font-semibold text-chart-2" : ""}>{formatTimes(post.ratio)} เท่า</span>],
  ["ไลก์", post => count(post.likes)],
  ["ความคิดเห็น", post => count(post.comments)],
  ["แชร์", post => count(post.shares)],
  ["บันทึก", post => count(post.saves)],
  ["ER", post => post.engagement_rate === null ? null : percentMetric(post.engagement_rate)],
  ["ลงเมื่อ", post => <>{day(post.published_at)} <span className="block text-muted-foreground">{clock(post.published_at)}</span></>],
  ["ยอด ณ วันที่", post => post.measured_at && day(post.measured_at)],
];

function Comparison({ posts }: { posts: ClipDetailPost[] }) {
  const rows = ROWS.map(([label, read]) => ({ label, cells: posts.map(read) })).filter(row => row.cells.some(cell => cell !== null));
  const reported = (label: string) => rows.some(row => row.label === label);
  return <section aria-labelledby="clip-compare">
    <h3 id="clip-compare" className="font-semibold">{posts.length > 1 ? "เทียบแต่ละแพลตฟอร์ม" : "ยอดของคลิป"}</h3>
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-sm tabular-nums">
        <thead><tr className="border-b border-border align-bottom">
          <td className="w-28 max-sm:w-20" />
          {posts.map((post, index) => <th key={index} scope="col" className="px-1.5 pb-2 text-right font-medium">
            {post.url ? <a href={post.url} target="_blank" rel="noopener noreferrer" title={`เปิดใน ${name(post.platform)}`} className="-mr-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1.5 hover:bg-muted">
              <PlatformIcon platform={post.platform} size={15} /><span className="max-sm:sr-only">{name(post.platform)}</span><ExternalLink size={12} aria-hidden="true" className="text-muted-foreground" /></a>
              : <span className="inline-flex min-h-11 items-center gap-1.5"><PlatformIcon platform={post.platform} size={15} /><span className="max-sm:sr-only">{name(post.platform)}</span></span>}</th>)}
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.label} className="border-b border-border last:border-0">
          <th scope="row" className="py-2 pr-2 text-left text-xs font-normal text-muted-foreground sm:text-sm">{row.label}</th>
          {row.cells.map((cell, index) => <td key={index} className="px-1.5 py-2 text-right max-sm:text-xs">{cell ?? <span className="text-muted-foreground"><span aria-hidden="true">—</span><span className="sr-only">ไม่มีข้อมูล</span></span>}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">
      {reported("เทียบกับปกติ") && "“ปกติ” คือค่ากลางของวิวคลิปในบัญชีเดียวกันที่ลงห่างกันไม่เกิน 60 วัน "}
      {posts.length > 1 && reported("ER") && "ER ของ TikTok และ Facebook นับแชร์ด้วย จึงเทียบกับ YouTube และ Instagram ตรง ๆ ไม่ได้"}
    </p>
  </section>;
}

/** The details of one clip in a dialog, over the list it was opened from. */
export function ClipDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [clip, setClip] = useState<ClipDetail | null | "loading" | "failed">("loading");
  useEffect(() => {
    const element = dialog.current, focused = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    element?.showModal();
    document.body.style.overflow = "hidden";
    return () => { element?.close(); document.body.style.overflow = overflow; focused?.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    getClip(id, controller.signal).then(setClip).catch(() => { if (!controller.signal.aborted) setClip("failed"); });
    return () => controller.abort();
  }, [id, attempt]);
  const loaded = clip !== null && typeof clip === "object" ? clip : null;

  return <dialog ref={dialog} aria-label="รายละเอียดคลิป" onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    className="m-auto max-h-[calc(100dvh-3rem)] w-[calc(100%-3rem)] max-w-3xl overflow-y-auto overscroll-contain rounded-3xl border border-border bg-card p-0 text-foreground backdrop:bg-background/70 backdrop:backdrop-blur-md sm:min-h-[min(34rem,calc(100dvh-3rem))] sm:shadow-2xl sm:shadow-black/40 max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0">
    <div className="min-h-full p-4 sm:p-6">
      <div className="flex items-start gap-4">
        {loaded ? <Cover key={loaded.id} sources={loaded.covers} className="h-32 w-24" /> : clip === "loading" && <Skeleton className="h-32 w-24 shrink-0" />}
        <div className="min-w-0 flex-1 pt-1">
          {loaded ? <>
            <h2 className="text-base leading-relaxed font-semibold break-words whitespace-pre-wrap">{loaded.caption || "ไม่มีคำบรรยาย"}</h2>
            <p className="mt-2 text-sm text-muted-foreground"><strong className="font-display text-xl font-semibold text-foreground">{formatCompactMetric(loaded.views)}</strong> วิว{loaded.posts.length > 1 && ` จาก ${loaded.posts.length} แพลตฟอร์ม`}
              {loaded.duration_sec ? <> <span aria-hidden="true">·</span> ยาว {Math.floor(loaded.duration_sec / 60)}:{String(loaded.duration_sec % 60).padStart(2, "0")}</> : null}</p>
          </> : <><p role="status" className={clip === "loading" ? "sr-only" : "min-h-32 text-sm text-muted-foreground"}>{clip === "loading" ? "กำลังโหลดคลิป…" : clip === null ? "ไม่พบคลิปนี้" : ""}</p>
            {clip === "loading" && <><SkeletonText lines={2} /><Skeleton className="mt-4 h-6 w-48 max-w-full" /></>}</>}
        </div>
        <button type="button" onClick={onClose} aria-label="ปิด" className="sticky top-4 -mt-1 -mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground hover:text-foreground"><X size={18} aria-hidden="true" /></button>
      </div>
      {clip === "failed" && <LoadError message="โหลดรายละเอียดไม่สำเร็จ กรุณาลองใหม่" onRetry={() => { setClip("loading"); setAttempt(value => value + 1); }} />}
      {clip === "loading" && <div className="mt-8">
        <Skeleton className="h-5 w-40" />
        <div className="mt-5 divide-y divide-border border-y border-border">{Array.from({ length: 7 }, (_, row) => <div key={row} className="grid grid-cols-4 gap-6 py-3"><Skeleton className="h-3.5 w-16" />{[0, 1, 2].map(cell => <Skeleton key={cell} className="ml-auto h-3.5 w-12" />)}</div>)}</div>
        <Skeleton className="mt-10 h-5 w-36" /><SkeletonBars className="mt-5 h-40" />
      </div>}
      {loaded && <div className="mt-8 space-y-10"><Comparison posts={loaded.posts} /><ClipDailyChart key={loaded.id} posts={loaded.posts} /></div>}
    </div>
  </dialog>;
}
