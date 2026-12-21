"use client";
import { useState, type ReactNode } from "react";
import { CheckCircle2, Film, RotateCw, Check, ArrowUpRight } from "lucide-react";
import { type Metric, formatMetric } from "@/lib/metrics";
import { cn } from "@/lib/utils";
export interface ProfileCardProps {
 displayName?: string; username: string; avatarUrl?: string; isVerified?: boolean; category?: string; tags?: string;
 profileUrl?: string; videoCount?: Metric; selectedPeriod?: string; onPeriodChange?: (period: string) => void;
 refreshLabel?: string; isRefreshing?: boolean; refreshSuccess?: boolean; refreshDisabled?: boolean; onRefresh?: () => void; className?: string;
 periodControls?: ReactNode; videoCountLabel?: string;
}
export function ProfileCard({ displayName, username, avatarUrl, isVerified = false, category, profileUrl, videoCount = null, selectedPeriod = "30d", onPeriodChange, isRefreshing = false, refreshSuccess = false, refreshDisabled = false, refreshLabel = "อัปเดตข้อมูล", onRefresh, className, periodControls, videoCountLabel = "คลิปในช่อง" }: ProfileCardProps) {
 const [imgError,setImgError] = useState(false);
 return <section className={cn("flex flex-col justify-between gap-6 py-2 xl:flex-row xl:items-center",className)} aria-label="ช่องที่กำลังวิเคราะห์">
   <div className="flex min-w-0 items-center gap-4">
     <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[18px] border border-border bg-secondary text-2xl font-semibold sm:h-20 sm:w-20">
       {avatarUrl && !imgError ? /* eslint-disable-next-line @next/next/no-img-element */
         <img src={avatarUrl} alt={displayName || username} width={80} height={80} referrerPolicy="no-referrer" onError={()=>setImgError(true)} className="h-full w-full object-cover"/> : (displayName || username).charAt(0).toUpperCase()}
     </div>
     <div className="min-w-0">
       <div className="flex items-center gap-2"><h2 className="break-words text-lg font-semibold tracking-tight sm:text-xl">{displayName || username}</h2>{isVerified && <CheckCircle2 size={18} className="shrink-0 text-primary" aria-label="บัญชียืนยันแล้ว"/>}</div>
       <a href={profileUrl || `https://www.tiktok.com/@${username}`} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary">@{username}<ArrowUpRight size={13}/></a>
       {category && <p className="mt-1 text-xs text-muted-foreground">{category}</p>}
       <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Film size={13}/>{formatMetric(videoCount)} {videoCountLabel}</p>
     </div>
   </div>
   <div className="flex flex-wrap items-center gap-3">
     {periodControls ?? <div className="flex rounded-lg border border-border bg-card p-1" role="group" aria-label="ช่วงเวลาวิเคราะห์">
       {["7d","30d","90d"].map(p => <button key={p} onClick={()=>onPeriodChange?.(p)} aria-pressed={selectedPeriod===p} className={cn("min-h-11 rounded-md px-3 text-sm font-medium",selectedPeriod===p ? "bg-action text-white" : "text-muted-foreground hover:bg-muted")}>{p.slice(0,-1)} วัน</button>)}
     </div>}
     {onRefresh && <button onClick={onRefresh} disabled={isRefreshing || refreshDisabled} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium hover:bg-secondary disabled:opacity-60">
       {refreshSuccess ? <Check size={15}/> : <RotateCw size={15} className={isRefreshing ? "animate-spin" : ""}/>}
       {refreshSuccess ? "อัปเดตแล้ว" : isRefreshing ? "กำลังอัปเดต…" : refreshLabel}
     </button>}
   </div>
 </section>;
}
