"use client";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, CalendarDays, ChartNoAxesCombined, Clapperboard } from "lucide-react";
import { cn } from "@/lib/utils";
import { CollectionStatus } from "@/components/collection-status";
export const navItems = [
  { label: "ภาพรวม", icon: LayoutGrid, href: "/" },
  { label: "ปฏิทิน", icon: CalendarDays, href: "/calendar" },
  { label: "วิเคราะห์", icon: ChartNoAxesCombined, href: "/analytics" },
  { label: "วิดีโอ", icon: Clapperboard, href: "/videos" },
];
export function Sidebar({ youtubeVideosHref, youtubeHomeHref }: { youtubeVideosHref?: string; youtubeHomeHref?: string } = {}) {
  const pathname = usePathname();
  const home = youtubeVideosHref ? youtubeHomeHref ?? "/?platform=youtube" : "/";
  const menu = youtubeVideosHref
    ? [{ ...navItems[0], href: home }, { ...navItems[3], href: youtubeVideosHref }]
    : navItems;
  const active = (href: string) => pathname === href.split("?")[0];
  return <>
    <aside className="hidden w-[216px] shrink-0 border-r border-border bg-card lg:block">
      <div className="sticky top-0 flex h-svh flex-col px-4 pb-8">
        {/* The brand block is as tall as the page header beside it, and shares its bottom rule, so the two read as one band. */}
        <Link href={home} className="-mx-4 mb-6 flex h-[92px] shrink-0 items-center gap-2.5 border-b border-border px-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" aria-label="BeeNoi หน้าภาพรวม">
          <Image src="/beenoi-mark.png" alt="" width={48} height={48} priority className="h-12 w-12 shrink-0" />
          <span className="font-display text-xl font-bold tracking-tight">BeeNoi</span>
        </Link>
        <nav aria-label="เมนูหลัก" className="space-y-1">
          {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
            className={cn("relative flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              active(href) ? "bg-muted text-foreground before:absolute before:inset-y-2.5 before:left-0 before:w-1 before:rounded-full before:bg-honey" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
            <Icon size={19}/>{label}
          </Link>)}
        </nav>
        <div className="mt-auto border-t border-border px-2 pt-5"><CollectionStatus /></div>
      </div>
    </aside>
    <nav aria-label="เมนูหลักบนมือถือ" className={cn("fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card px-2 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] lg:hidden", youtubeVideosHref ? "grid-cols-2" : "grid-cols-4")}>
      {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
        className={cn("relative flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-ring",
          active(href) ? "text-foreground before:absolute before:-top-2 before:left-1/2 before:h-1 before:w-8 before:-translate-x-1/2 before:rounded-full before:bg-honey" : "text-muted-foreground")}><Icon size={20}/>{label}</Link>)}
    </nav>
  </>;
}
