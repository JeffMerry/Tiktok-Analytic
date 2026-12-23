"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltipCard, PlatformIcon } from "@/components/platform-icon";
import type { ClipDetailPost } from "@/lib/clips";
import { formatCompactMetric } from "@/lib/metrics";
import { PLATFORM_COLORS, PLATFORM_LABELS } from "@/lib/platforms";

/** Fewer days than this are told in words, not drawn. */
const MIN_DAYS = 3;
const name = (platform: string) => PLATFORM_LABELS[platform] ?? platform;
const day = (value: string, full = false) => new Date(`${value}T12:00:00+07:00`)
  .toLocaleDateString("th-TH", { day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}), timeZone: "Asia/Bangkok" });

/** How many days it took to reach half of today's views; NULL unless every one of those days is known. */
function daysToHalf(post: ClipDetailPost): number | null {
  if (!post.fromStart || post.views === null) return null;
  let sum = 0;
  for (const [index, { views }] of post.days.entries()) {
    if (views === null) return null;
    sum += views;
    if (sum >= Number(post.views) / 2) return index + 1;
  }
  return null;
}

/** Views gained each day on one platform at a time, since platforms differ too much in size to share an axis. */
export function ClipDailyChart({ posts }: { posts: ClipDetailPost[] }) {
  const drawn = posts.filter(post => post.days.length >= MIN_DAYS), waiting = posts.filter(post => post.days.length < MIN_DAYS);
  const [chosen, setChosen] = useState(() => [...drawn].sort((a, b) => b.days.length - a.days.length)[0]?.platform);
  const post = drawn.find(item => item.platform === chosen);
  const half = post ? daysToHalf(post) : null, latest = post?.days.at(-1);
  const estimated = post?.days.some(item => item.estimated), unknown = post?.days.some(item => item.views === null);
  const value = (item: ClipDetailPost["days"][number]) => item.views === null ? "ไม่ทราบ" : `${item.views.toLocaleString("en")}${item.estimated ? " (เฉลี่ย)" : ""}`;

  return <section aria-labelledby="clip-daily">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id="clip-daily" className="font-semibold">วิวที่เพิ่มแต่ละวัน</h3>
      {drawn.length > 1 && <div role="group" aria-label="แพลตฟอร์มในกราฟ" className="flex rounded-full border border-border p-1">
        {drawn.map(item => <button key={item.platform} type="button" aria-pressed={item.platform === chosen} onClick={() => setChosen(item.platform)} className="honey-tab inline-flex items-center gap-1.5">
          <PlatformIcon platform={item.platform} size={14} /><span className="max-sm:sr-only">{name(item.platform)}</span></button>)}
      </div>}
    </div>
    {post && latest && <>
      <p className="mt-1 text-sm text-muted-foreground">
        {drawn.length === 1 && <><PlatformIcon platform={post.platform} size={13} className="mr-1.5 inline-block align-[-2px]" />{name(post.platform)} </>}
        {half !== null && <><strong className="font-semibold text-foreground">ครึ่งหนึ่งของวิวมาใน{half === 1 ? "วันแรก" : ` ${half} วันแรก`}</strong> </>}
        วันล่าสุดที่วัดครบ ({day(latest.date)}) ได้เพิ่ม {formatCompactMetric(latest.views)}
      </p>
      <div className="mt-4 h-56">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={post.days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid stroke="var(--border)" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="date" tickFormatter={date => day(String(date))} minTickGap={24} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} tickLine={false} axisLine={{ stroke: "var(--border)" }} />
            <YAxis tickFormatter={views => formatCompactMetric(Number(views))} allowDecimals={false} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={48} />
            <Tooltip cursor={{ fill: "var(--muted)", fillOpacity: 0.6 }} content={({ active, payload }) => {
              const row = payload?.[0]?.payload as ClipDetailPost["days"][number] | undefined;
              return active && row ? <ChartTooltipCard title={day(row.date, true)} rows={[{ key: "views", platform: post.platform, label: "วิวที่เพิ่ม", value: value(row) }]} /> : null;
            }} />
            <Bar dataKey="views" maxBarSize={24} isAnimationActive={false}
              shape={(props: { payload?: ClipDetailPost["days"][number] }) => <Rectangle {...props} radius={[4, 4, 0, 0]} fill={PLATFORM_COLORS[post.platform]} fillOpacity={props.payload?.estimated ? 0.45 : 1} />} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {(estimated || unknown) && <p className="mt-2 text-xs text-muted-foreground">
        {estimated && "แท่งสีจางคือค่าเฉลี่ยของวันที่เก็บยอดไม่ครบ "}{unknown && "ช่วงที่ว่างคือวันที่ไม่ทราบยอด"}</p>}
      <details className="mt-2 text-xs">
        <summary className="inline-flex min-h-9 items-center text-muted-foreground hover:text-foreground">ดูตัวเลขเป็นตาราง</summary>
        <div className="mt-2 max-h-60 overflow-auto rounded-xl border border-border">
          <table className="w-full tabular-nums">
            <caption className="sr-only">วิวที่เพิ่มแต่ละวันใน {name(post.platform)}</caption>
            <thead className="sticky top-0 bg-muted text-muted-foreground"><tr><th scope="col" className="px-3 py-2 text-left font-medium">วันที่</th><th scope="col" className="px-3 py-2 text-right font-medium">วิวที่เพิ่ม</th></tr></thead>
            <tbody>{[...post.days].reverse().map(item => <tr key={item.date} className="border-t border-border">
              <th scope="row" className="px-3 py-1.5 text-left font-normal text-muted-foreground">{day(item.date, true)}</th><td className="px-3 py-1.5 text-right">{value(item)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </>}
    {waiting.length > 0 && <p className={`text-sm text-muted-foreground ${post ? "mt-3 border-t border-border pt-3" : "mt-1"}`}>
      {waiting.map(item => name(item.platform)).join(", ")} มียอดรายวันไม่ถึง {MIN_DAYS} วัน จึงยังไม่มีกราฟ</p>}
  </section>;
}
