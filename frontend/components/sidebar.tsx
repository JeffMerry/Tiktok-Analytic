"use client";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, CalendarDays, ChartNoAxesCombined, ChevronLeft, Clapperboard } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarCollapsed } from "@/lib/sidebar";
import { CollectionStatus } from "@/components/collection-status";
export const navItems = [
  { label: "Overview", icon: LayoutGrid, href: "/" },
  { label: "Calendar", icon: CalendarDays, href: "/calendar" },
  { label: "Analytics", icon: ChartNoAxesCombined, href: "/analytics" },
  { label: "Videos", icon: Clapperboard, href: "/videos" },
];
export function Sidebar({ youtubeVideosHref, youtubeHomeHref }: { youtubeVideosHref?: string; youtubeHomeHref?: string } = {}) {
  const pathname = usePathname();
  const [collapsed, toggle] = useSidebarCollapsed();
  const home = youtubeVideosHref ? youtubeHomeHref ?? "/?platform=youtube" : "/";
  const menu = youtubeVideosHref
    ? [{ ...navItems[0], href: home }, { ...navItems[3], href: youtubeVideosHref }]
    : navItems;
  const active = (href: string) => pathname === href.split("?")[0];
  return <>
    <aside id="sidebar" className="hidden w-[216px] shrink-0 border-r border-border bg-card lg:block rail:w-[72px]">
      <div className="sticky top-0 z-20 flex h-svh flex-col px-4 pb-8 rail:px-3">
        {/* The brand block is as tall as the page header beside it, and shares its bottom rule, so the two read as one band. */}
        <Link href={home} className="-mx-4 mb-6 flex h-[92px] shrink-0 items-center gap-2.5 border-b border-border pr-16 pl-4 rail:-mx-3 rail:mb-4 rail:justify-center rail:px-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" aria-label="BeeNoi Overview">
          <Image src="/beenoi-bee.png" alt="" width={48} height={48} priority className="h-12 w-12 shrink-0" />
          <span className="font-display text-xl font-bold tracking-tight rail:hidden">BeeNoi</span>
        </Link>
        {/* Beside the brand while open; under the header rule once collapsed. */}
        <button type="button" onClick={toggle} aria-expanded={!collapsed} aria-controls="sidebar" aria-label="เมนูด้านข้าง" title={collapsed ? "กางเมนู" : "หุบเมนู"}
          className="absolute top-[27px] right-4 flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground rail:static rail:mx-auto rail:mb-4">
          <ChevronLeft size={18} aria-hidden="true" className="rail:rotate-180" />
        </button>
        <nav aria-label="เมนูหลัก" className="space-y-1">
          {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
            className={cn("group relative flex items-center gap-3 rounded-xl px-4 py-3 rail:mx-auto rail:h-11 rail:w-11 rail:justify-center rail:p-0 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              active(href) ? "bg-muted text-foreground before:absolute before:inset-y-2.5 before:left-0 before:w-1 before:rounded-full before:bg-honey rail:border rail:border-border rail:before:hidden" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
            <Icon size={19} className={cn("shrink-0", active(href) && "text-honey")}/>
            {/* Collapsed, the label becomes a tooltip beside its icon. */}
            <span className="rail:pointer-events-none rail:absolute rail:left-full rail:ml-3 rail:rounded-lg rail:border rail:border-border rail:bg-popover rail:px-3 rail:py-1.5 rail:whitespace-nowrap rail:text-foreground rail:opacity-0 rail:shadow-xl rail:group-hover:opacity-100 rail:group-focus-visible:opacity-100">{label}</span>
          </Link>)}
        </nav>
        <div className="mt-auto border-t border-border px-2 pt-5 rail:px-0"><CollectionStatus /></div>
      </div>
    </aside>
    <nav aria-label="เมนูหลักบนมือถือ" className={cn("fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card px-2 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] lg:hidden", youtubeVideosHref ? "grid-cols-2" : "grid-cols-4")}>
      {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
        className={cn("relative flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-ring",
          active(href) ? "text-foreground before:absolute before:-top-2 before:left-1/2 before:h-1 before:w-8 before:-translate-x-1/2 before:rounded-full before:bg-honey" : "text-muted-foreground")}><Icon size={20}/>{label}</Link>)}
    </nav>
  </>;
}
