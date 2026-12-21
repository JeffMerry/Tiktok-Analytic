"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, CalendarDays, ChartNoAxesCombined, Clapperboard } from "lucide-react";
import { cn } from "@/lib/utils";
export const navItems = [
  { label: "ภาพรวม", icon: LayoutGrid, href: "/" },
  { label: "ปฏิทิน", icon: CalendarDays, href: "/calendar" },
  { label: "วิเคราะห์", icon: ChartNoAxesCombined, href: "/analytics" },
  { label: "วิดีโอ", icon: Clapperboard, href: "/videos" },
];
export function Sidebar({ youtubeVideosHref, youtubeHomeHref }: { youtubeVideosHref?: string; youtubeHomeHref?: string } = {}) {
  const pathname = usePathname();
  const home = youtubeVideosHref ? youtubeHomeHref ?? "/?platform=youtube" : "/";
  const platform = youtubeVideosHref ? "YouTube" : "TikTok";
  const menu = youtubeVideosHref
    ? [{ ...navItems[0], href: home }, { ...navItems[3], href: youtubeVideosHref }]
    : navItems;
  const active = (href: string) => pathname === href.split("?")[0];
  return <>
    <aside className="hidden w-[216px] shrink-0 border-r border-border bg-card lg:block">
      <div className="sticky top-0 flex h-svh flex-col px-4 py-8">
        <Link href={home} className="mb-14 flex items-center gap-3 px-2" aria-label={`${platform} Analytic หน้าภาพรวม`}>
          <span className="font-sans text-lg font-semibold leading-tight tracking-tight">{platform}<span className="ml-1 font-normal text-muted-foreground">Analytic</span></span>
        </Link>
        <nav aria-label="เมนูหลัก" className="space-y-2">
          {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
            className={cn("flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-colors", active(href) ? "bg-primary/8 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
            <Icon size={19}/>{label}
          </Link>)}
        </nav>
        <div className="mt-auto border-t border-border px-2 pt-5 text-xs leading-6 text-muted-foreground">เวลาทั้งหมดแสดงตาม<br/><span className="text-foreground">กรุงเทพฯ (UTC+7)</span></div>
      </div>
    </aside>
    <nav aria-label="เมนูหลักบนมือถือ" className={cn("fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card px-2 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] lg:hidden", youtubeVideosHref ? "grid-cols-2" : "grid-cols-4")}>
      {menu.map(({ label, icon: Icon, href }) => <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}
        className={cn("flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium", active(href) ? "text-primary bg-primary/6" : "text-muted-foreground")}><Icon size={20}/>{label}</Link>)}
    </nav>
  </>;
}
