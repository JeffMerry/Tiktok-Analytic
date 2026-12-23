/** A grey block standing in for something still loading. Decorative: say what is loading in a role="status" beside it. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`block bg-secondary motion-safe:animate-pulse ${className.includes("rounded-") ? "" : "rounded-md"} ${className}`} />;
}

/** Lines of text still loading; the last one is shorter, as in a paragraph. */
export function SkeletonText({ lines = 2, className = "" }: { lines?: number; className?: string }) {
  return <span aria-hidden="true" className={`block space-y-2 ${className}`}>
    {Array.from({ length: lines }, (_, index) => <Skeleton key={index} className={`h-3.5 ${lines > 1 && index === lines - 1 ? "w-3/5" : "w-full"}`} />)}
  </span>;
}

/** Bar heights for a chart still loading, in per cent. */
const BARS = [30, 45, 62, 55, 80, 48, 38, 70, 90, 58, 42, 66, 50, 74, 36, 60];
export function SkeletonBars({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`flex items-end gap-2 border-b border-border ${className}`}>
    {BARS.map((height, index) => <span key={index} className="flex-1 rounded-t bg-secondary motion-safe:animate-pulse" style={{ height: `${height}%` }} />)}
  </span>;
}
