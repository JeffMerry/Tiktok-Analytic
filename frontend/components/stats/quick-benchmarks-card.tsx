"use client";
import { Play, Heart, MessageCircle, Share2 } from "lucide-react";
export interface QuickBenchmarksData { avgViews: number; avgLikes: number; avgComments: number; avgShares: number; }
export function QuickBenchmarksCard({ data }: { data?: QuickBenchmarksData }) {
 const items = [{name:"ยอดวิว",value:data?.avgViews,icon:Play},{name:"ไลก์",value:data?.avgLikes,icon:Heart},{name:"ความคิดเห็น",value:data?.avgComments,icon:MessageCircle},{name:"แชร์",value:data?.avgShares,icon:Share2}];
 return <section className="rounded-[20px] border border-border bg-card p-5 sm:p-6"><h2 className="text-base font-semibold">หนึ่งคลิปได้ผลตอบรับเท่าไร</h2><p className="mt-1 text-xs text-muted-foreground">ค่าเฉลี่ยของคลิปที่ติดตามในระบบ</p><dl className="mt-4 divide-y divide-border">{items.map(({name,value,icon:Icon})=><div key={name} className="flex items-center justify-between gap-3 py-3"><dt className="flex items-center gap-2 text-xs text-muted-foreground"><Icon size={14}/>{name}</dt><dd className="font-display text-sm font-bold tabular-nums">{value?.toLocaleString("th-TH") ?? "—"}</dd></div>)}</dl></section>;
}
