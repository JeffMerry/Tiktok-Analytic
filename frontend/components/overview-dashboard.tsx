"use client";
import { useState } from "react";
import { ExpandableCaption } from "./expandable-caption";
import { FollowersChart } from "./followers-chart";
import { ProfileCard } from "./stats/profile-card";
import { BaseStatCard } from "./stats/base-stat-card";
import { TopVideosCard, TopVideoItem } from "./stats/top-videos-card";
import { IS_STAGING_V2 } from "@/lib/config";
import { type Metric, formatMetric, formatCompactMetric, metricInteger, metricRatio, sumMetrics, percentMetric, metricSign, imageSource } from "@/lib/metrics";

interface Counters { views: Metric; likes: Metric; comments: Metric; shares: Metric; }
interface ReportVideo { id?: string; video_id: string; caption: string | null; cover_url: string | null; duration: number | null; posted_at: string | null; latest: Counters | null; viewIncrease?: Metric; }
interface Period {
 start: string; end: string; baseline: string; observedDays: number; boundaryDaysAvailable: boolean; videoSnapshotsComplete: boolean;
 followers: Metric; views: Metric; likes: Metric; comments: Metric; shares: Metric; engagement: Metric; published: number;
}
interface Comparison { current: Metric; previous: Metric; difference: Metric; percent: Metric; }
export interface OverviewReport {
 generatedAt: string;
 days: number;
 profile: { id?: string | number; username: string; displayName?: string; avatarUrl?: string; isVerified?: boolean; followers: Metric; likes: Metric; videoCount: Metric; recordedDate: string | null; updatedAt: string | null; };
 quality: { trackedVideos: number; reportedVideos: Metric; measuredVideos: number; oldestVideoUpdate: string | null; };
 period: Period; previous: Period;
 comparison: { followers: Comparison; views: Comparison; published: Comparison; engagement: Comparison; };
 daily: { date: string; followersTotal: Metric; followers: Metric; likes: Metric; published: number; }[];
 cohort: { tracked: number; measured: number; totalViews: Metric; totalLikes: Metric; totalComments: Metric; totalShares: Metric; medianViews: Metric; avgViews: Metric; engagement: Metric; };
 topVideos: ReportVideo[]; topGainers: ReportVideo[];
}
const num = formatMetric;
const date = (value: string) => new Date(`${value}T12:00:00+07:00`).toLocaleDateString("th-TH", {day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Bangkok"});
const range = (p: {start:string;end:string}) => `${date(p.start)} – ${date(p.end)}`;
function mapVideo(v: ReportVideo, index: number, username: string): TopVideoItem {
 const views = v.latest?.views ?? null, interactions = sumMetrics([v.latest?.likes,v.latest?.comments,v.latest?.shares]);
 const posted = v.posted_at ? new Date(v.posted_at) : null;
 const er = metricRatio(interactions,views);
 return { id:v.id ?? v.video_id, rank:index+1, title:v.caption || "ไม่มีคำบรรยาย", thumbnail:imageSource(v.cover_url), duration:v.duration ? `${Math.floor(v.duration/60)}:${String(Math.floor(v.duration%60)).padStart(2,"0")}` : "—",
 url:`https://www.tiktok.com/@${username}/video/${v.video_id}`, sharesPerThousand:metricRatio(v.latest?.shares,views,1000),
 date:posted?.toLocaleDateString("th-TH",{timeZone:"Asia/Bangkok",dateStyle:"medium"}) ?? "ไม่ทราบวันเผยแพร่", postedTime:posted?.toLocaleTimeString("th-TH",{timeZone:"Asia/Bangkok",hour:"2-digit",minute:"2-digit"}) ?? "—",
 views, viewsFormatted:formatCompactMetric(views), likes:formatCompactMetric(v.latest?.likes),comments:formatCompactMetric(v.latest?.comments),shares:formatCompactMetric(v.latest?.shares),engagementRate:er === "—" ? er : `${er}%` };
}
export function OverviewDashboard({ data, selectedPeriod, onPeriodChange, onRefresh, isRefreshing, refreshSuccess, isLoading = false, showPartialFollowers = false }: {
 data: OverviewReport; selectedPeriod: string; onPeriodChange:(p:string)=>void; onRefresh:()=>void; isRefreshing:boolean; refreshSuccess:boolean; isLoading?: boolean;
 showPartialFollowers?: boolean;
}) {
 const [ranking,setRanking] = useState<"published"|"gainers">("published");
 const {profile,period,previous,cohort,comparison} = data;
 const compared = `เทียบ ${range(previous)}`;
 const comparisonLabel = (c: Comparison) => c.previous === null ? "ช่วงก่อนหน้ามีข้อมูลไม่พอสำหรับเปรียบเทียบ" : `ช่วงก่อน: ${num(c.previous)}${c.percent===null ? " • ไม่คำนวณ % เมื่อฐานไม่เป็นบวก" : ""}`;
 const snapshots = showPartialFollowers && period.followers === null
   ? data.daily.filter(point => metricInteger(point.followersTotal) !== null) : [];
 const first = snapshots[0];
 const last = snapshots.at(-1);
 const startingTotal = metricInteger(first?.followersTotal);
 const endingTotal = metricInteger(last?.followersTotal);
 const firstDayChange = first && first.date === period.start ? metricInteger(first.followers) : null;
 const actualStart = firstDayChange !== null ? period.baseline : first?.date;
 const partialFollowers = startingTotal !== null && endingTotal !== null && actualStart && last && actualStart < last.date
   ? { value: (endingTotal - startingTotal + (firstDayChange ?? BigInt(0))).toString(), start: actualStart, end: last.date }
   : null;
 const followerNote = partialFollowers
   ? `เทียบยอด ${range(partialFollowers)} · ข้อมูลยังไม่ครบช่วงที่เลือก`
   : showPartialFollowers && period.followers === null ? "ยังไม่มีข้อมูลต้นและปลายช่วงพอคำนวณ" : comparisonLabel(comparison.followers);
 return <div className="space-y-6">
   <ProfileCard {...profile} videoCount={profile.videoCount} avatarUrl={imageSource(profile.avatarUrl)} selectedPeriod={selectedPeriod} onPeriodChange={onPeriodChange} onRefresh={onRefresh} isRefreshing={isRefreshing} refreshDisabled={isLoading} refreshSuccess={refreshSuccess} refreshLabel={IS_STAGING_V2 ? "โหลดข้อมูลอีกครั้ง" : undefined}/>
   <section aria-label="สถานะช่องปัจจุบัน" className="flex flex-wrap gap-x-7 gap-y-2 border-b border-border pb-5 text-xs text-muted-foreground">
     <span>ยอดสะสมล่าสุดของช่อง</span><span>ผู้ติดตาม <strong className="text-foreground">{num(profile.followers)}</strong></span><span>ไลก์ <strong className="text-foreground">{num(profile.likes)}</strong></span><span>คลิป <strong className="text-foreground">{num(profile.videoCount)}</strong></span>
     {showPartialFollowers && profile.recordedDate && <span>บันทึกล่าสุด {date(profile.recordedDate)}</span>}
   </section>
   <section aria-labelledby="report-period-heading" className="space-y-4">
   <div className="flex flex-wrap items-start justify-between gap-2">
     <div><h2 id="report-period-heading" className="text-base font-semibold">ผลงาน {range(period)}</h2><p className="mt-1 text-xs text-muted-foreground">{compared} • ไม่รวมวันนี้</p></div>
     <p role="status" className="min-h-5 text-sm text-muted-foreground">{isLoading ? `กำลังโหลดรายงาน ${Number.parseInt(selectedPeriod, 10)} วัน…` : ""}</p>
   </div>
   <div className="metric-strip">
     <BaseStatCard loading={isLoading} title={partialFollowers ? "ผู้ติดตามเพิ่มสุทธิที่วัดได้" : "ผู้ติดตามเพิ่มสุทธิ"}
       value={num(partialFollowers?.value ?? period.followers)} change={comparison.followers.percent} comparisonText={followerNote}/>
     <BaseStatCard loading={isLoading} title="ยอดวิวเพิ่ม" value={num(period.views)} change={comparison.views.percent} comparisonText={comparisonLabel(comparison.views)}/>
     <BaseStatCard loading={isLoading} title="คลิปที่เผยแพร่และติดตาม" value={num(period.published)} change={comparison.published.percent} comparisonText={comparisonLabel(comparison.published)}/>
     <BaseStatCard loading={isLoading} title="ER จากยอดที่เพิ่ม" value={percentMetric(period.engagement)} showChange={false} comparisonText={comparison.engagement.difference===null ? "ข้อมูลยังไม่พอเทียบช่วงก่อน" : `${metricSign(comparison.engagement.difference)>0?"+":""}${formatMetric(comparison.engagement.difference,2)} จุดเปอร์เซ็นต์จากช่วงก่อน`}/>
   </div>
   </section>
   <FollowersChart points={data.daily} loading={isLoading} />
   <div aria-busy={isLoading} inert={isLoading} className={`grid items-start gap-6 xl:grid-cols-3 ${isLoading ? "opacity-40" : ""}`}>
     <div className="min-w-0 space-y-3 xl:col-span-2"><div className="flex flex-wrap gap-2" role="group" aria-label="จัดอันดับคลิป">{(["published","gainers"] as const).map(key=><button key={key} onClick={()=>setRanking(key)} aria-pressed={ranking===key} className={`min-h-11 rounded-lg px-3 py-2 text-sm ${ranking===key?"bg-action text-white":"bg-card text-muted-foreground border border-border"}`}>{key==="published"?"คลิปที่เผยแพร่ในช่วงนี้":"คลิปที่ยอดวิวเพิ่มสูงสุด"}</button>)}</div>
       {ranking==="published" ? <TopVideosCard videos={data.topVideos.map((video,index)=>mapVideo(video,index,profile.username))} title="คลิปใหม่ที่ได้ยอดวิวสูงสุด" subtitle={`เผยแพร่ ${range(period)} • เรียงตามยอดสะสมล่าสุด คลิปต่างอายุอาจได้เปรียบต่างกัน`}/> : <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6"><h2 className="font-semibold">คลิปที่ยอดวิวเพิ่มสูงสุด</h2><p className="mt-1 text-xs text-muted-foreground">{range(period)} • เฉพาะคลิปที่มีข้อมูลพอคำนวณ รวมคลิปเก่า</p><div className="mt-4 divide-y divide-border">{data.topGainers.length ? data.topGainers.map((v,i)=><div key={v.id ?? v.video_id} className="flex items-start gap-3 py-4"><span className="pt-1 text-xs text-muted-foreground">{i+1}</span><div className="min-w-0 flex-1"><ExpandableCaption key={v.caption} text={v.caption || "ไม่มีคำบรรยาย"} href={`https://www.tiktok.com/@${profile.username}/video/${v.video_id}`} /></div><strong className="shrink-0 pt-1 font-display text-sm text-primary">+{num(v.viewIncrease)}</strong></div>) : <p className="py-8 text-sm text-muted-foreground">ยังไม่มีคลิปที่มีข้อมูลต้นช่วงและปลายช่วงพอคำนวณยอดวิวเพิ่ม</p>}</div></section>}
     </div>
     <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6"><h2 className="font-semibold">ผลตอบรับของคลิปใหม่</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">คลิปที่เผยแพร่ในช่วงนี้ ใช้ยอดสะสมล่าสุด ไม่ใช่ยอดที่เกิดเฉพาะในช่วง • มีสถิติ {cohort.measured}/{cohort.tracked} คลิป</p><dl className="mt-4 divide-y divide-border">{[
       ["ยอดวิวมัธยฐาน",num(cohort.medianViews)],["ยอดวิวเฉลี่ย",num(cohort.avgViews)],["ER ถ่วงน้ำหนัก",percentMetric(cohort.engagement)],
       ["ไลก์รวม",num(cohort.totalLikes)],["ความคิดเห็นรวม",num(cohort.totalComments)],["แชร์รวม",num(cohort.totalShares)],
       ["แชร์ต่อ 1,000 วิว",metricRatio(cohort.totalShares,cohort.totalViews,1000)]
     ].map(([label,value])=><div key={label} className="flex items-center justify-between gap-3 py-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-display text-sm font-bold">{value}</dd></div>)}</dl><p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">ER = (ไลก์ + ความคิดเห็น + แชร์) ÷ วิว × 100<br/>ค่ามัธยฐานช่วยลดผลของคลิปไวรัลต่อค่าเฉลี่ย ผู้ติดตามเพิ่มสุทธิเป็นข้อมูลระดับช่อง ไม่ได้ระบุว่ามาจากคลิปใด</p></section>
   </div>
 </div>;
}
