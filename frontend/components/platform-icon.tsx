import { type SimpleIcon, siFacebook, siInstagram, siTiktok, siYoutube } from "simple-icons";
import { PLATFORM_COLORS } from "@/lib/platforms";

const ICONS: Record<string, SimpleIcon> = { tiktok: siTiktok, youtube: siYoutube, instagram: siInstagram, facebook: siFacebook };

/**
 * A platform's logo from Simple Icons, drawn in the platform's colour on this page (the same colour as its bars and lines),
 * so it also reads as the chart legend. TikTok's own brand colour is black, which would vanish on the dark background.
 */
export function PlatformIcon({ platform, size = 16, className = "", color }: { platform: string; size?: number; className?: string; color?: string }) {
  const icon = ICONS[platform];
  if (!icon) return <span aria-hidden="true" className={`shrink-0 rounded-full ${className}`}
    style={{ width: size * 0.6, height: size * 0.6, background: color ?? PLATFORM_COLORS[platform] ?? "currentColor" }} />;
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} className={`shrink-0 ${className}`}
    fill={color ?? PLATFORM_COLORS[platform] ?? "currentColor"}>
    <path d={icon.path} />
  </svg>;
}

/** A chart legend: each series named with its platform's logo, so identity never rests on colour alone. */
export function PlatformLegend({ items, className = "" }: { items: { key: string; platform: string; label: string }[]; className?: string }) {
  return <ul aria-label="คำอธิบายสี" className={`flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground ${className}`}>
    {items.map(item => <li key={item.key} className="inline-flex items-center gap-1.5">
      <PlatformIcon platform={item.platform} size={13} />{item.label}
    </li>)}
  </ul>;
}

/** The hover card shared by the overview charts: the period, each series with its logo, and an optional total. */
export function ChartTooltipCard({ title, rows, total }: {
  title: string; rows: { key: string; platform: string; label: string; value: string }[]; total?: string;
}) {
  return <div className="min-w-44 rounded-xl border border-border bg-popover px-3 py-2.5 text-xs shadow-xl shadow-black/30">
    <p className="mb-1.5 font-medium text-foreground">{title}</p>
    <ul className="space-y-1">
      {rows.map(row => <li key={row.key} className="flex items-center justify-between gap-4">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground"><PlatformIcon platform={row.platform} size={12} />{row.label}</span>
        <span className="font-semibold tabular-nums text-foreground">{row.value}</span>
      </li>)}
    </ul>
    {total !== undefined && <p className="mt-1.5 flex justify-between gap-4 border-t border-border pt-1.5 text-muted-foreground">
      รวม<span className="font-semibold tabular-nums text-foreground">{total}</span>
    </p>}
  </div>;
}
