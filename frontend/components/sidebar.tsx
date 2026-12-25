"use client";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, CalendarDays, ChartNoAxesCombined, ChevronLeft, Clapperboard } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarCollapsed } from "@/lib/sidebar";
import { ChannelSwitch } from "@/components/channel-switch";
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
    <aside id="sidebar" className="hidden w-[232px] shrink-0 lg:block rail:w-[72px]">
      <div className="sticky top-0 z-20 flex h-svh flex-col overflow-visible px-3 pb-6">
        {/* As tall as the page header beside it. */}
        <Link href={home} className="mb-3 flex h-16 shrink-0 items-center gap-2.5 rounded-xl pr-12 pl-2 rail:mb-1 rail:justify-center rail:px-0 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring" aria-label="BeeNoi Overview">
          <Image src="/beenoi-bee.png" alt="" width={36} height={36} priority className="h-9 w-9 shrink-0" />
          <span className="font-display text-lg font-bold tracking-tight rail:hidden">BeeNoi</span>
        </Link>
        {/* Beside the brand while open; under it once collapsed. */}
        <button type="button" onClick={toggle} aria-expanded={!collapsed} aria-controls="sidebar" aria-label="เมนูด้านข้าง" title={collapsed ? "กางเมนู" : "หุบเมนู"}
          className="absolute top-2.5 right-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-card hover:text-foreground rail:static rail:mx-auto rail:mb-3">
          <ChevronLeft size={18} aria-hidden="true" className="rail:rotate-180" />
        </button>
        <ChannelSwitch placement="sidebar" />
        <nav aria-label="เมนูหลัก" className="space-y-1">
          {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
            className={cn("group relative flex min-h-11 items-center gap-3 rounded-xl px-3.5 rail:mx-auto rail:w-11 rail:justify-center rail:px-0 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              active(href) ? "bg-card text-foreground" : "text-muted-foreground hover:bg-card/60 hover:text-foreground")}>
            <Icon size={19} className={cn("shrink-0", active(href) && "text-honey")}/>
            <span className="rail-tooltip">{label}</span>
          </Link>)}
        </nav>
        <div className="mt-auto px-3 pt-5 rail:px-0"><CollectionStatus /></div>
      </div>
    </aside>
    <nav aria-label="เมนูหลักบนมือถือ" className={cn("fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card px-2 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] lg:hidden", youtubeVideosHref ? "grid-cols-2" : "grid-cols-4")}>
      {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
        className={cn("relative flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-ring",
          active(href) ? "text-foreground before:absolute before:-top-2 before:left-1/2 before:h-1 before:w-8 before:-translate-x-1/2 before:rounded-full before:bg-honey" : "text-muted-foreground")}><Icon size={20}/>{label}</Link>)}
    </nav>
  </>;
}
