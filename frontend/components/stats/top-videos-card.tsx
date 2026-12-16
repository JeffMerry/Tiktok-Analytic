"use client";
import { useState } from "react";
import Link from "next/link";
import { Clapperboard, ArrowUpRight, Heart, MessageCircle, Share2 } from "lucide-react";
import { ExpandableCaption } from "@/components/expandable-caption";
import type { Metric } from "@/lib/metrics";
export interface TopVideoItem {
 id: string; rank: number; title: string; thumbnail: string; duration: string; date: string; postedTime: string;
 views: Metric; viewsFormatted: string; likes: string; comments: string; shares: string; engagementRate: string;
 url?: string;
 sharesPerThousand?: string;
}
function Cover({ video, large = false }: { video: TopVideoItem; large?: boolean }) {
 const [failed,setFailed] = useState(false);
 return <div className={large ? "relative flex h-32 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary" : "relative flex h-24 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary"}>
   {video.thumbnail && !failed ? /* eslint-disable-next-line @next/next/no-img-element */
     <img src={video.thumbnail} alt="" width={large ? 96 : 64} height={large ? 128 : 96} referrerPolicy="no-referrer" loading="lazy" onError={()=>setFailed(true)} className="h-full w-full object-cover"/> : <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-muted-foreground"><Clapperboard size={22}/><span className="text-[10px]">ไม่มีภาพปก</span></div>}
   {video.duration !== "—" && <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1.5 py-0.5 font-display text-[10px] text-white">{video.duration}</span>}
 </div>;
}
export function TopVideosCard({ videos = [], viewAllHref = "/videos", onViewAll, library = false, title = "คลิปที่คนดูมากที่สุด", subtitle = "เรียงจากยอดวิวสะสมของคลิปที่ติดตาม" }: { videos?: TopVideoItem[]; viewAllHref?: string | null; onViewAll?: () => void; library?: boolean; title?: string; subtitle?: string }) {
 const VideoHeading = library ? "h2" : "h3";
 return <section className={library ? "" : "min-w-0 rounded-[20px] border border-border bg-card p-5 sm:p-6"}>
   {!library && <div className="mb-5 flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-base font-semibold">{title}</h2><p className="mt-1 text-xs text-muted-foreground">{subtitle}</p></div>
     {onViewAll ? <button onClick={onViewAll} className="flex min-h-11 items-center gap-1 text-sm font-medium text-primary">ดูทุกคลิป<ArrowUpRight size={14}/></button> : viewAllHref && <Link href={viewAllHref} className="flex min-h-11 items-center gap-1 text-sm font-medium text-primary">ดูทุกคลิป<ArrowUpRight size={14}/></Link>}
   </div>}
   {videos.length===0 && <p className="py-12 text-center text-sm text-muted-foreground">ยังไม่มีคลิปที่มีสถิติตรงตามเงื่อนไขนี้</p>}
   <div className={library ? "grid grid-cols-1 gap-x-8 md:grid-cols-2 2xl:grid-cols-3" : "divide-y divide-border"}>
     {videos.map(video => <article key={video.id} className={library ? "flex min-w-0 items-start gap-4 border-b border-border py-5" : "flex min-w-0 items-start gap-3 py-4 first:pt-0 last:pb-0 sm:gap-4"}>
       {!library && <span className="w-4 shrink-0 pt-2 font-display text-xs text-muted-foreground">{video.rank}</span>}
       <Cover video={video} large={library}/>
       <div className="min-w-0 flex-1">
         <ExpandableCaption key={video.title} as={VideoHeading} text={video.title} href={video.url} />
         <p className="mt-1 text-xs text-muted-foreground">{video.date} เวลา {video.postedTime}</p>
         <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2"><p className="break-all font-display text-lg font-semibold tabular-nums">{video.viewsFormatted}<span className="ml-1.5 font-sans text-xs font-normal text-muted-foreground">วิว</span></p><span className="text-xs text-muted-foreground">ER {video.engagementRate}</span></div>
         <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
           <span className="inline-flex items-center gap-1" aria-label={`${video.likes} ไลก์`}><Heart size={12}/>{video.likes}</span><span className="inline-flex items-center gap-1" aria-label={`${video.comments} ความคิดเห็น`}><MessageCircle size={12}/>{video.comments}</span><span className="inline-flex items-center gap-1" aria-label={`${video.shares} แชร์`}><Share2 size={12}/>{video.shares}</span>
         </div>
         {video.sharesPerThousand && <p className="mt-2 text-xs text-muted-foreground">แชร์ต่อ 1,000 วิว: {video.sharesPerThousand}</p>}
       </div>
     </article>)}
   </div>
 </section>;
}
