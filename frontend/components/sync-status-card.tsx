"use client";
import {formatMetric} from '@/lib/metrics';

export interface ChannelSyncStatus {
  running: boolean;
  lastSuccessfulAt: string | null;
  lastFullScanAt: string | null;
  olderScanPending: boolean;
  latestRun: {
    status: "running" | "succeeded" | "partial" | "failed";
    started_at: string;
    finished_at: string | null;
    videos_processed: number | null;
    pages_processed: number | null;
    api_requests: number;
    quota_units?:number|null;
    error_message: string | null;
  } | null;
  scheduler: { mode: "internal" | "external" | "off"; schedule: string; timeZone: string };
}

const dateTime = (value: string | null) => value ? new Date(value).toLocaleString("th-TH", {
  timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short",
}) : "ยังไม่มีประวัติ";

export function SyncStatusCard({ status }: { status: ChannelSyncStatus | null }) {
  const run = status?.latestRun;
  const label = status?.running ? "กำลังอัปเดตข้อมูล" : !run ? "ยังไม่มีประวัติการอัปเดต" : {
    running: "งานก่อนหน้าหยุดทำงาน", succeeded: "อัปเดตชุดข้อมูลสำเร็จ", partial: "อัปเดตสำเร็จบางส่วน", failed: "อัปเดตไม่สำเร็จ",
  }[run.status];
  return (
    <section aria-label="สถานะการอัปเดตข้อมูล" aria-live="polite" className="border-t border-border pt-6 text-xs leading-relaxed text-muted-foreground">
      <div className="flex flex-wrap justify-between gap-2">
        <p className={`font-medium ${status?.running ? "text-primary" : run?.status === "succeeded" ? "text-success" : "text-warning"}`}>
          {status ? label : "ยังตรวจสถานะการอัปเดตไม่ได้"}
        </p>
        <p>สำเร็จล่าสุด: {dateTime(status?.lastSuccessfulAt ?? null)} (เวลาไทย)</p>
      </div>
      {run?.error_message && <p className="mt-2 text-warning">{run.error_message}</p>}
      <details className="mt-2"><summary className="min-h-11 w-fit py-3 text-muted-foreground hover:text-primary">รายละเอียดการอัปเดต</summary>
      {run && <p className="mt-2 leading-relaxed">เริ่ม {dateTime(run.started_at)}{run.finished_at ? ` · จบ ${dateTime(run.finished_at)}` : ""} · บันทึก {formatMetric(run.videos_processed)} คลิป · {formatMetric(run.pages_processed)} หน้า · {formatMetric(run.api_requests)} คำขอ{run.quota_units!==undefined?` · โควตาที่จอง ${formatMetric(run.quota_units)} คำขอ`:''}</p>}
      {status && <p className="mt-2">
        {status.scheduler.mode === "internal" ? "อัปเดตอัตโนมัติในระบบตามเวลาที่ตั้งไว้ (เวลาไทย)" : status.scheduler.mode === "external" ? "ใช้บริการตั้งเวลาภายนอก (ยังไม่ยืนยันการตั้งเวลา)" : "ปิดการอัปเดตอัตโนมัติ"}
        {" · "}สแกนถึงคลิปเก่าสุดล่าสุด: {dateTime(status.lastFullScanAt)}
        {status.olderScanPending ? " · ยังมีคลิปเก่ารอรอบถัดไป" : ""}
      </p>}
      </details>
    </section>
  );
}
