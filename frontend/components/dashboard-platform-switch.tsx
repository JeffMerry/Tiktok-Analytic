import Link from "next/link";

const OPTIONS = [
  { id: "all", label: "ภาพรวม", href: "/" },
  { id: "youtube", label: "YouTube", href: "/?platform=youtube" },
] as const;

export function DashboardPlatformSwitch({ selected, showYouTube = true }: { selected: "all" | "youtube"; showYouTube?: boolean }) {
  return <nav aria-label="แพลตฟอร์ม" className="flex gap-1">
    {OPTIONS.filter(option => showYouTube || option.id !== "youtube").map(({ id, label, href }) =>
      <Link key={id} href={href} aria-current={selected === id ? "page" : undefined}
        className={`inline-flex min-h-11 items-center rounded-xl px-3.5 transition-colors text-sm font-semibold ${selected === id
          ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
        {label}
      </Link>
    )}
  </nav>;
}
