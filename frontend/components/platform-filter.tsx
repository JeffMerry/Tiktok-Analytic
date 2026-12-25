"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { PlatformIcon } from "@/components/platform-icon";
import { PLATFORM_LABELS } from "@/lib/platforms";

/** A compact button that opens a checklist of platforms. At least one stays ticked. */
export function PlatformFilter({ available, selected, onChange, rightFrom }: {
  available: string[]; selected: string[]; onChange: (next: string[]) => void; /** When the filter sits at the right edge, so its menu opens leftwards. "always" is the page header, where phones show the logos only. */
  rightFrom?: "always" | "lg";
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    // On the document, so Escape still closes after a disabled control has dropped focus.
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  const all = selected.length === available.length;
  const label = all ? "ทุกแพลตฟอร์ม" : selected.length === 1 ? PLATFORM_LABELS[selected[0]] ?? selected[0] : `${selected.length} แพลตฟอร์ม`;
  const toggle = (platform: string) => {
    const next = selected.includes(platform) ? selected.filter(item => item !== platform) : [...selected, platform];
    if (next.length) onChange(available.filter(item => next.includes(item)));
  };
  return <div ref={root} className="relative">
    <button ref={trigger} type="button" aria-haspopup="true" aria-expanded={open} aria-controls="platform-options" onClick={() => setOpen(value => !value)}
      className="header-control max-w-full text-left">
      <span aria-hidden="true" className="flex items-center gap-1">
        {selected.map(platform => <PlatformIcon key={platform} platform={platform} size={14} />)}
      </span>
      <span className={`min-w-0 break-words ${rightFrom === "always" ? "max-sm:sr-only" : ""}`}><span className="sr-only">แพลตฟอร์ม: </span>{label}</span>
      <ChevronDown size={16} aria-hidden="true" className={`text-muted-foreground transition-transform ${rightFrom === "always" ? "max-[359px]:hidden" : ""} ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <div id="platform-options" role="group" aria-label="เลือกแพลตฟอร์ม"
      className={`absolute ${rightFrom === "always" ? "right-0" : rightFrom === "lg" ? "left-0 lg:right-0 lg:left-auto" : "left-0"} z-30 mt-2 w-60 rounded-2xl border border-border bg-popover p-2 shadow-xl shadow-black/30`}>
      {available.map(platform => {
        const on = selected.includes(platform);
        return <label key={platform} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-sm hover:bg-secondary ${on ? "text-foreground" : "text-muted-foreground"}`}>
          <input type="checkbox" checked={on} disabled={on && selected.length === 1} onChange={() => toggle(platform)}
            className="h-4 w-4 accent-[var(--honey)] disabled:opacity-60" />
          <PlatformIcon platform={platform} size={16} />
          <span className="font-medium">{PLATFORM_LABELS[platform] ?? platform}</span>
        </label>;
      })}
      <div className="mt-1 border-t border-border pt-1">
        <button type="button" disabled={all} onClick={() => onChange(available)}
          className="flex min-h-11 w-full items-center rounded-xl px-3 text-sm text-primary hover:bg-secondary disabled:text-muted-foreground disabled:hover:bg-transparent">
          เลือกทั้งหมด
        </button>
      </div>
    </div>}
  </div>;
}
