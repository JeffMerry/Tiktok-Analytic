"use client";
import { useState } from "react";
import { ExpandableCaption } from "./expandable-caption";
import { FollowersChart } from "./followers-chart";
import { ProfileCard } from "./stats/profile-card";
import { BaseStatCard } from "./stats/base-stat-card";
import { TopVideosCard, TopVideoItem } from "./stats/top-videos-card";

interface Counters { views: number; likes: number; comments: number; shares: number; }
interface ReportVideo { video_id: string; caption: string | null; cover_url: string | null; duration: number | null; posted_at: string; latest: Counters; viewIncrease?: number; }
interface Period {
 start: string; end: string; baseline: string; observedDays: number; boundaryDaysAvailable: boolean; videoSnapshotsComplete: boolean;
 followers: number | null; views: number | null; likes: number | null; comments: number | null; shares: number | null; engagement: number | null; published: number;
}
interface Comparison { current: number | null; previous: number | null; difference: number | null; percent: number | null; }
export interface OverviewReport {
 generatedAt: string;
 days: number;
 profile: { username: string; displayName?: string; avatarUrl?: string; isVerified?: boolean; followers: number | null; likes: number | null; videoCount: number | null; recordedDate: string | null; updatedAt: string | null; };
 quality: { trackedVideos: number; reportedVideos: number | null; measuredVideos: number; oldestVideoUpdate: string | null; };
 period: Period; previous: Period;
 comparison: { followers: Comparison; views: Comparison; published: Comparison; engagement: Comparison; };
 daily: { date: string; followersTotal: number | null; followers: number | null; likes: number | null; published: number; }[];
 cohort: { tracked: number; measured: number; totalViews: number | null; totalLikes: number | null; totalComments: number | null; totalShares: number | null; medianViews: number | null; avgViews: number | null; engagement: number | null; };
 topVideos: ReportVideo[]; topGainers: ReportVideo[];
}
const num = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("th-TH");
const date = (value: string) => new Date(`${value}T12:00:00+07:00`).toLocaleDateString("th-TH", {day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Bangkok"});
const range = (p: {start:string;end:string}) => `${date(p.start)} – ${date(p.end)}`;
const compact = (value: number) => Intl.NumberFormat("en",{notation:"compact",maximumFractionDigits:1}).format(value);
function mapVideo(v: ReportVideo, index: number): TopVideoItem {
 const views = Number(v.latest?.views ?? 0), interactions = Number(v.latest?.likes ?? 0)+Number(v.latest?.comments ?? 0)+Number(v.latest?.shares ?? 0);
 const posted = new Date(v.posted_at);
 return { id:v.video_id, rank:index+1, title:v.caption || "ไม่มีคำบรรยาย", thumbnail:v.cover_url || "", duration:v.duration ? `${Math.floor(v.duration/60)}:${String(v.duration%60).padStart(2,"0")}` : "—",
 url:`https://www.tiktok.com/@jjayallday/video/${v.video_id}`, sharesPerThousand:views>0 ? (Number(v.latest?.shares ?? 0)/views*1000).toFixed(2) : "—",
 date:posted.toLocaleDateString("th-TH",{timeZone:"Asia/Bangkok",dateStyle:"medium"}), postedTime:posted.toLocaleTimeString("th-TH",{timeZone:"Asia/Bangkok",hour:"2-digit",minute:"2-digit"}),
 views, viewsFormatted:compact(views), likes:compact(v.latest?.likes ?? 0),comments:compact(v.latest?.comments ?? 0),shares:compact(v.latest?.shares ?? 0),engagementRate:views>0 ? `${(interactions/views*100).toFixed(2)}%` : "—" };
}
export function OverviewDashboard({ data, selectedPeriod, onPeriodChange, onRefresh, isRefreshing, refreshSuccess, isLoading = false }: {
 data: OverviewReport; selectedPeriod: string; onPeriodChange:(p:string)=>void; onRefresh:()=>void; isRefreshing:boolean; refreshSuccess:boolean; isLoading?: boolean;
}) {
 const [ranking,setRanking] = useState<"published"|"gainers">("published");
 const {profile,period,previous,cohort,comparison} = data;
 const compared = `เทียบ ${range(previous)}`;
 const comparisonLabel = (c: Comparison) => c.previous === null ? "ช่วงก่อนหน้ามีข้อมูลไม่พอสำหรับเปรียบเทียบ" : `ช่วงก่อน: ${num(c.previous)}${c.percent===null ? " • ไม่คำนวณ % เมื่อฐานไม่เป็นบวก" : ""}`;
 return <div className="space-y-6">
   <ProfileCard {...profile} videoCount={profile.videoCount ?? undefined} selectedPeriod={selectedPeriod} onPeriodChange={onPeriodChange} onRefresh={onRefresh} isRefreshing={isRefreshing} refreshDisabled={isLoading} refreshSuccess={refreshSuccess}/>
   <section aria-label="สถานะช่องปัจจุบัน" className="flex flex-wrap gap-x-7 gap-y-2 border-b border-border pb-5 text-xs text-muted-foreground">
     <span>ยอดสะสมล่าสุดของช่อง</span><span>ผู้ติดตาม <strong className="text-foreground">{num(profile.followers)}</strong></span><span>ไลก์ <strong className="text-foreground">{num(profile.likes)}</strong></span><span>คลิป <strong className="text-foreground">{num(profile.videoCount)}</strong></span>
   </section>
   <section aria-labelledby="report-period-heading" className="space-y-4">
   <div className="flex flex-wrap items-start justify-between gap-2">
     <div><h2 id="report-period-heading" className="text-base font-semibold">ผลงาน {range(period)}</h2><p className="mt-1 text-xs text-muted-foreground">{compared} • ไม่รวมวันนี้</p></div>
     <p role="status" className="min-h-5 text-sm text-muted-foreground">{isLoading ? `กำลังโหลดรายงาน ${Number.parseInt(selectedPeriod, 10)} วัน…` : ""}</p>
   </div>
   <div className="metric-strip">
     <BaseStatCard loading={isLoading} title="ผู้ติดตามเพิ่มสุทธิ" value={num(period.followers)} change={comparison.followers.percent} comparisonText={comparisonLabel(comparison.followers)}/>
     <BaseStatCard loading={isLoading} title="ยอดวิวเพิ่ม" value={num(period.views)} change={comparison.views.percent} comparisonText={comparisonLabel(comparison.views)}/>
     <BaseStatCard loading={isLoading} title="คลิปที่เผยแพร่และติดตาม" value={num(period.published)} change={comparison.published.percent} comparisonText={comparisonLabel(comparison.published)}/>
     <BaseStatCard loading={isLoading} title="ER จากยอดที่เพิ่ม" value={period.engagement===null ? "—" : `${period.engagement.toFixed(2)}%`} showChange={false} comparisonText={comparison.engagement.difference===null ? "ข้อมูลยังไม่พอเทียบช่วงก่อน" : `${comparison.engagement.difference>0?"+":""}${comparison.engagement.difference.toFixed(2)} จุดเปอร์เซ็นต์จากช่วงก่อน`}/>
   </div>
   </section>
   <FollowersChart points={data.daily} loading={isLoading} />
   <div aria-busy={isLoading} inert={isLoading} className={`grid items-start gap-6 xl:grid-cols-3 ${isLoading ? "opacity-40" : ""}`}>
     <div className="min-w-0 space-y-3 xl:col-span-2"><div className="flex flex-wrap gap-2" role="group" aria-label="จัดอันดับคลิป">{(["published","gainers"] as const).map(key=><button key={key} onClick={()=>setRanking(key)} aria-pressed={ranking===key} className={`min-h-11 rounded-lg px-3 py-2 text-sm ${ranking===key?"bg-action text-white":"bg-card text-muted-foreground border border-border"}`}>{key==="published"?"คลิปที่เผยแพร่ในช่วงนี้":"คลิปที่ยอดวิวเพิ่มสูงสุด"}</button>)}</div>
       {ranking==="published" ? <TopVideosCard videos={data.topVideos.map(mapVideo)} title="คลิปใหม่ที่ได้ยอดวิวสูงสุด" subtitle={`เผยแพร่ ${range(period)} • เรียงตามยอดสะสมล่าสุด คลิปต่างอายุอาจได้เปรียบต่างกัน`}/> : <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6"><h2 className="font-semibold">คลิปที่ยอดวิวเพิ่มสูงสุด</h2><p className="mt-1 text-xs text-muted-foreground">{range(period)} • เฉพาะคลิปที่มีข้อมูลพอคำนวณ รวมคลิปเก่า</p><div className="mt-4 divide-y divide-border">{data.topGainers.length ? data.topGainers.map((v,i)=><div key={v.video_id} className="flex items-start gap-3 py-4"><span className="pt-1 text-xs text-muted-foreground">{i+1}</span><div className="min-w-0 flex-1"><ExpandableCaption key={v.caption} text={v.caption || "ไม่มีคำบรรยาย"} href={`https://www.tiktok.com/@${profile.username}/video/${v.video_id}`} /></div><strong className="shrink-0 pt-1 font-display text-sm text-primary">+{num(v.viewIncrease)}</strong></div>) : <p className="py-8 text-sm text-muted-foreground">ยังไม่มีคลิปที่มีข้อมูลต้นช่วงและปลายช่วงพอคำนวณยอดวิวเพิ่ม</p>}</div></section>}
     </div>
     <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6"><h2 className="font-semibold">ผลตอบรับของคลิปใหม่</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">คลิปที่เผยแพร่ในช่วงนี้ ใช้ยอดสะสมล่าสุด ไม่ใช่ยอดที่เกิดเฉพาะในช่วง • มีสถิติ {cohort.measured}/{cohort.tracked} คลิป</p><dl className="mt-4 divide-y divide-border">{[
       ["ยอดวิวมัธยฐาน",num(cohort.medianViews)],["ยอดวิวเฉลี่ย",num(cohort.avgViews)],["ER ถ่วงน้ำหนัก",cohort.engagement===null?"—":`${cohort.engagement.toFixed(2)}%`],
       ["ไลก์รวม",num(cohort.totalLikes)],["ความคิดเห็นรวม",num(cohort.totalComments)],["แชร์รวม",num(cohort.totalShares)],
       ["แชร์ต่อ 1,000 วิว",cohort.totalViews && cohort.totalShares!==null ? (cohort.totalShares/cohort.totalViews*1000).toFixed(2) : "—"]
     ].map(([label,value])=><div key={label} className="flex items-center justify-between gap-3 py-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-display text-sm font-bold">{value}</dd></div>)}</dl><p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">ER = (ไลก์ + ความคิดเห็น + แชร์) ÷ วิว × 100<br/>ค่ามัธยฐานช่วยลดผลของคลิปไวรัลต่อค่าเฉลี่ย ผู้ติดตามเพิ่มสุทธิเป็นข้อมูลระดับช่อง ไม่ได้ระบุว่ามาจากคลิปใด</p></section>
   </div>
 </div>;
}
