import { Skeleton, SkeletonBars, SkeletonText } from "@/components/skeleton";

/** The Overview page while its figures load, in the same places the figures will take. */
export function OverviewSkeleton() {
  return <div className="space-y-12">
    <p role="status" className="sr-only">กำลังโหลดข้อมูลภาพรวม…</p>
    <div className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="h-14 w-14 rounded-full" />
        <div className="flex-1 space-y-2"><Skeleton className="h-5 w-40 max-w-full" /><Skeleton className="h-3.5 w-52 max-w-full" /></div>
        <Skeleton className="h-11 w-28 rounded-full max-sm:hidden" />
      </div>
      <div className="max-w-3xl space-y-4"><Skeleton className="h-8 w-4/5" /><SkeletonText lines={3} className="max-w-xl" /></div>
    </div>
    <div className="overflow-hidden rounded-3xl border border-border bg-card">
      <div className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="min-h-32 space-y-3 bg-card p-4 sm:p-5">
          <Skeleton className="h-3.5 w-16" /><Skeleton className="h-8 w-24 max-w-full" /><Skeleton className="h-3.5 w-14" /></div>)}
      </div>
      <div className="grid xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div className="p-5 sm:p-6"><Skeleton className="h-5 w-44" /><Skeleton className="mt-3 h-3.5 w-64 max-w-full" /><SkeletonBars className="mt-6 h-64 sm:h-72" /></div>
        <div className="space-y-6 border-t border-border p-5 sm:p-6 xl:border-t-0 xl:border-l"><Skeleton className="h-5 w-48 max-w-full" />
          {Array.from({ length: 6 }, (_, index) => <div key={index} className="flex justify-between gap-6"><Skeleton className="h-4 w-32" /><Skeleton className="h-4 w-16" /></div>)}</div>
      </div>
    </div>
  </div>;
}
