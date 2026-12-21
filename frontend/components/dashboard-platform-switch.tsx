import Link from "next/link";
import type { CollectorPlatform } from "@/lib/collector-api";

export function DashboardPlatformSwitch({ selected }: { selected: CollectorPlatform }) {
  return <nav aria-label="แพลตฟอร์ม" className="flex gap-1 rounded-xl border border-border bg-muted p-1">
    {([{ id: "tiktok", label: "TikTok" }, { id: "youtube", label: "YouTube" }] as const).map(({ id, label }) =>
      <Link key={id} href={id === "tiktok" ? "/" : "/?platform=youtube"} aria-current={selected === id ? "page" : undefined}
        className={`inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold ${selected === id
          ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
        {label}
      </Link>
    )}
  </nav>;
}
