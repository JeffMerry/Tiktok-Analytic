"use client";
import { useMemo, useState } from "react";
export interface HeatmapDayRow {
 dayIndex: number; dayName: string; dayNameTH: string; dayShortTH: string; dateLabel?: string;
 hours: Array<{ hour: number; label: string; views: number; engagement: number; videoCount: number; intensity: number }>;
}
const shades = ["#263445","#2D3D60","#3C5180","#526CA1","#6F89BD","#8FA6D5","#B1C3EA","#DBE5FF"];
export function TimeSlotsHeatmapCard({ data = [] }: { data?: HeatmapDayRow[] }) {
 const [metric,setMetric] = useState<"views"|"engagement">("views");
 const [selected,setSelected] = useState<{ day: string; cell: HeatmapDayRow["hours"][number] }|null>(null);
 const maximum = useMemo(()=>Math.max(...data.flatMap(row=>row.hours.map(c=>c[metric])),1),[data,metric]);
 return <section className="overflow-hidden rounded-[20px] border border-border bg-card p-5 sm:p-6">
   <div className="mb-6 flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-base font-semibold">วันและเวลาโพสต์</h2><p className="mt-1 text-sm text-muted-foreground">สีสว่างแสดงค่าเฉลี่ยสูง ช่องที่ไม่มีคลิปใช้สีเทา</p></div>
     <select aria-label="สถิติในแผนภูมิวันและเวลา" value={metric} onChange={e=>setMetric(e.target.value as typeof metric)} className="rounded-lg border border-border bg-card px-3 py-2 text-xs"><option value="views">ยอดวิวเฉลี่ย</option><option value="engagement">การมีส่วนร่วมเฉลี่ย</option></select>
   </div>
   {data.length===0 ? <p className="py-8 text-sm text-muted-foreground">ยังไม่มีข้อมูลช่วงเวลาโพสต์</p> : <div className="overflow-x-auto pb-3"><div className="min-w-[760px]">
     <div className="mb-2 grid grid-cols-[64px_repeat(24,1fr)] gap-1 text-center text-[10px] text-muted-foreground"><span className="text-left">เวลาไทย</span>{Array.from({length:24},(_,h)=><span key={h}>{String(h).padStart(2,"0")}</span>)}</div>
     <div className="space-y-1">{data.map(row=><div key={row.dayIndex} className="grid grid-cols-[64px_repeat(24,1fr)] items-center gap-1"><span className="text-xs font-medium">{row.dayShortTH}</span>
       {row.hours.map(cell=><button key={cell.hour} type="button" onMouseEnter={()=>setSelected({day:row.dayNameTH,cell})} onFocus={()=>setSelected({day:row.dayNameTH,cell})} onClick={()=>setSelected({day:row.dayNameTH,cell})}
         aria-label={`${row.dayNameTH} ${cell.label} น. ${cell.videoCount} คลิป ยอดวิวเฉลี่ย ${cell.views.toLocaleString("th-TH")} การมีส่วนร่วม ${cell.engagement}%`}
         style={{background: shades[cell.videoCount===0 ? 0 : Math.max(1,Math.ceil(cell[metric]/maximum*7))]}} className="h-8 rounded-md hover:ring-2 hover:ring-primary/50"/>)}</div>)}</div>
   </div></div>}
   <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4 text-xs"><p className="min-h-5 text-muted-foreground" aria-live="polite">{selected ? `${selected.day} ${selected.cell.label} น. • ${selected.cell.videoCount} คลิป • เฉลี่ย ${selected.cell.views.toLocaleString("th-TH")} วิว • ER ${selected.cell.engagement}%` : "เลือกช่องเวลาเพื่อดูรายละเอียด เลื่อนตารางด้านข้างเพื่อดูครบ 24 ชั่วโมง"}</p><div className="flex items-center gap-2 text-[10px] text-muted-foreground"><span>น้อย</span><div className="flex gap-0.5">{shades.map(c=><span key={c} className="h-2.5 w-3 rounded-sm" style={{background:c}}/>)}</div><span>มาก</span></div></div>
 </section>;
}
