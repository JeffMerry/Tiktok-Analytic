"use client";

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { DailyViews } from "@/lib/collector-api";
import { formatCompactMetric, formatMetric, safeChartNumber } from "@/lib/metrics";

const dateFormat = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" });
const shortDate = (value: string) => dateFormat.format(new Date(`${value}T12:00:00+07:00`));

export function YouTubeViewsChart({ points }: { points: DailyViews[] }) {
  const data = points.map(point => ({ ...point, chartViews: safeChartNumber(point.views) }));
  const hasComparableDays = points.some(point => point.views !== null);
  const hasPlottableDays = data.some(point => point.chartViews !== null);

  return <>
    <div className="mt-5 h-64 min-w-0">
      {hasPlottableDays ? <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 12, right: 18, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
          <XAxis dataKey="date" tickFormatter={shortDate} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} minTickGap={25} />
          <YAxis tickFormatter={formatCompactMetric} stroke="var(--muted-foreground)" tick={{ fontSize: 11 }} allowDecimals={false} width={60} />
          <Tooltip content={({ active, payload }) => {
            const point: DailyViews | undefined = payload?.[0]?.payload;
            if (!active || !point) return null;
            return <div className="rounded-lg border border-border bg-popover p-3 text-sm">
              <p>{shortDate(point.date)}</p>
              <p className="mt-1 font-semibold">{formatMetric(point.views)} วิว</p>
              <p className="mt-1 text-xs text-muted-foreground">เทียบจาก {formatMetric(point.clips)} คลิป</p>
            </div>;
          }} />
          <Line type="linear" dataKey="chartViews" name="ยอดวิวเพิ่ม" stroke="var(--chart-2)" strokeWidth={2.5}
            dot={{ r: 4, fill: "var(--card)" }} connectNulls={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer> : <p className="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground">
        {hasComparableDays ? "ยอดวิวมีค่ามากเกินขอบเขตของกราฟ ดูตัวเลขเต็มได้ในตาราง" : "ยังไม่มีข้อมูลสองวันติดกันที่ใช้เทียบยอดวิวในช่วงที่เลือก"}
      </p>}
    </div>
    {hasComparableDays && <details className="mt-4 border-t border-border pt-2">
      <summary className="cursor-pointer py-2 text-sm text-primary">ดูยอดวิวและจำนวนคลิปที่เทียบรายวัน</summary>
      <table className="mt-2 w-full text-sm tabular-nums">
        <thead className="text-muted-foreground"><tr>
          <th scope="col" className="py-2 text-left">วันที่</th>
          <th scope="col" className="py-2 text-right">ยอดวิวเพิ่ม</th>
          <th scope="col" className="py-2 text-right">คลิปที่เทียบ</th>
        </tr></thead>
        <tbody>{[...points].reverse().map(point => <tr key={point.date} className="border-t border-border">
          <th scope="row" className="py-2 text-left font-normal"><time dateTime={point.date}>{point.date}</time></th>
          <td className="py-2 text-right">{formatMetric(point.views)}</td>
          <td className="py-2 text-right">{point.views === null ? "—" : formatMetric(point.clips)}</td>
        </tr>)}</tbody>
      </table>
    </details>}
  </>;
}
