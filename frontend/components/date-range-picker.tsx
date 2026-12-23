"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays } from "lucide-react";
import { OVERVIEW_PERIODS, type OverviewRange, rangeQuery } from "@/lib/platforms";

const MAX_DAYS = 366;
const bangkokToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const shift = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const length = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
const thaiDate = (value: string, year: boolean) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok" });

/** The period of the page: a button showing the dates, opening presets and a from–to pair of date fields. */
export function DateRangePicker({ range, from, to, today: serverToday }: { range: OverviewRange; from?: string; to?: string; today?: string }) {
  const router = useRouter();
  const today = serverToday ?? bangkokToday();
  const shownFrom = from ?? ("from" in range ? range.from : shift(today, -((range as { days: number }).days - 1)));
  const shownTo = to ?? ("to" in range ? range.to : today);
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(shownFrom);
  const [end, setEnd] = useState(shownTo);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  /** Goes to the period, keeping the platforms chosen in the filter. */
  const go = (next: OverviewRange) => {
    const platforms = new URLSearchParams(window.location.search).get("platforms");
    setOpen(false);
    router.push(`/?${rangeQuery(next)}${platforms ? `&platforms=${encodeURIComponent(platforms)}` : ""}`);
  };

  const problem = !start || !end ? "เลือกทั้งวันเริ่มและวันสิ้นสุด"
    : start > end ? "วันเริ่มต้องไม่เกินวันสิ้นสุด"
      : end > today ? "วันสิ้นสุดต้องไม่เกินวันนี้"
        : length(start, end) > MAX_DAYS ? `เลือกได้ไม่เกิน ${MAX_DAYS} วัน` : null;
  const sameYear = shownFrom.slice(0, 4) === shownTo.slice(0, 4);
  const preset = "days" in range ? range.days : null;

  return <div ref={root} className="relative">
    <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => {
      if (!open) { setStart(shownFrom); setEnd(shownTo); }
      setOpen(value => !value);
    }} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-sm font-semibold hover:border-input sm:px-4">
      <CalendarDays size={16} aria-hidden="true" className="text-muted-foreground" />
      <span className="sr-only">ช่วงวันที่: </span>
      <span className="tabular-nums">{thaiDate(shownFrom, !sameYear)} – {thaiDate(shownTo, true)}</span>
    </button>
    {open && <div role="dialog" aria-label="เลือกช่วงวันที่"
      className="absolute right-0 z-40 mt-2 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-border bg-popover p-4 shadow-xl shadow-black/30">
      <p className="text-xs text-muted-foreground">ย้อนหลังจากวันนี้</p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {OVERVIEW_PERIODS.map(value => <button key={value} type="button" onClick={() => go({ days: value })} aria-pressed={preset === value}
          className={`min-h-10 rounded-full border text-sm font-semibold ${preset === value ? "relative border-honey/70 bg-muted text-foreground after:absolute after:bottom-1 after:left-1/2 after:h-[3px] after:w-5 after:-translate-x-1/2 after:rounded-full after:bg-honey" : "border-border hover:border-input"}`}>
          {value} วัน
        </button>)}
      </div>
      <form className="mt-4 border-t border-border pt-4" onSubmit={event => { event.preventDefault(); if (!problem) go({ from: start, to: end }); }}>
        <p className="text-xs text-muted-foreground">กำหนดเอง</p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">ตั้งแต่
            <input type="date" value={start} max={end || today} onChange={event => setStart(event.target.value)} required
              className="mt-1 block min-h-10 w-full rounded-lg border border-border bg-muted px-2 text-sm text-foreground [color-scheme:dark]" />
          </label>
          <label className="text-xs text-muted-foreground">ถึง
            <input type="date" value={end} min={start} max={today} onChange={event => setEnd(event.target.value)} required
              className="mt-1 block min-h-10 w-full rounded-lg border border-border bg-muted px-2 text-sm text-foreground [color-scheme:dark]" />
          </label>
        </div>
        <p role="status" className="mt-2 min-h-5 text-xs text-warning">{problem ?? ""}</p>
        <button type="submit" disabled={problem !== null}
          className="mt-1 min-h-10 w-full rounded-full bg-action text-sm font-semibold text-white hover:bg-action/90 disabled:cursor-not-allowed disabled:opacity-40">
          {problem ? "แสดงช่วงนี้" : `แสดงช่วงนี้ (${length(start, end)} วัน)`}
        </button>
      </form>
    </div>}
  </div>;
}
