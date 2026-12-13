"use client";

export interface ChannelSyncStatus {
  running: boolean;
  lastSuccessfulAt: string | null;
  lastFullScanAt: string | null;
  olderScanPending: boolean;
  latestRun: {
    status: "running" | "succeeded" | "partial" | "failed";
    started_at: string;
    finished_at: string | null;
    videos_processed: number;
    pages_processed: number;
    api_requests: number;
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
    <section aria-label="สถานะการอัปเดตข้อมูล" aria-live="polite" className="rounded-xl border border-zinc-800 bg-[#10131a] p-4 text-xs text-zinc-400">
      <div className="flex flex-wrap justify-between gap-2">
        <p className={`font-semibold ${status?.running ? "text-blue-400" : run?.status === "succeeded" ? "text-emerald-400" : "text-amber-400"}`}>
          {status ? label : "ยังตรวจสถานะการอัปเดตไม่ได้"}
        </p>
        <p>สำเร็จล่าสุด: {dateTime(status?.lastSuccessfulAt ?? null)} (เวลาไทย)</p>
      </div>
      {run && <p className="mt-2">เริ่ม {dateTime(run.started_at)}{run.finished_at ? ` · จบ ${dateTime(run.finished_at)}` : ""} · บันทึก {run.videos_processed.toLocaleString()} คลิป · {run.pages_processed} หน้า · {run.api_requests} คำขอ</p>}
      {run?.error_message && <p className="mt-2 text-amber-400">{run.error_message}</p>}
      {status && <p className="mt-2">
        {status.scheduler.mode === "internal" ? "อัปเดตอัตโนมัติในระบบตามเวลาที่ตั้งไว้ (เวลาไทย)" : status.scheduler.mode === "external" ? "ใช้บริการตั้งเวลาภายนอก (ยังไม่ยืนยันการตั้งเวลา)" : "ปิดการอัปเดตอัตโนมัติ"}
        {" · "}สแกนถึงคลิปเก่าสุดล่าสุด: {dateTime(status.lastFullScanAt)}
        {status.olderScanPending ? " · ยังมีคลิปเก่ารอรอบถัดไป" : ""}
      </p>}
    </section>
  );
}
