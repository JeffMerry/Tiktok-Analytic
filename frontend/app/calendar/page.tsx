"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { LoadError } from "@/components/load-error";
import { TopVideosCard, type TopVideoItem } from "@/components/stats/top-videos-card";
import { getCalendarData, type CalendarVideoItem, type YearMonthStat } from "@/src/services/api";

import { IS_STAGING_V2 } from "@/lib/config";
import { formatMetric, formatCompactMetric, sumMetrics, percentMetric, imageSource } from "@/lib/metrics";
const months = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const weekdays = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const number = formatMetric;
const compact = formatCompactMetric;
const postedTime = (video: CalendarVideoItem) => video.posted_at ? new Date(video.posted_at).toLocaleTimeString("th-TH", {
  timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hour12: false,
}) : "—";
function bangkokToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}
function mapVideo(video: CalendarVideoItem, index: number): TopVideoItem {
  return {
    id: String(video.id), rank: index + 1, title: video.caption || "ไม่มีคำบรรยาย", thumbnail: imageSource(video.cover_url),
    duration: video.duration != null && video.duration > 0 ? `${Math.floor(video.duration / 60)}:${String(video.duration % 60).padStart(2, "0")}` : "—",
    date: video.posted_at ? new Date(video.posted_at).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium" }) : "ไม่ทราบวันเผยแพร่",
    postedTime: postedTime(video), views: video.views, viewsFormatted: compact(video.views),
    likes: compact(video.likes), comments: compact(video.comments), shares: compact(video.shares),
    engagementRate: percentMetric(video.engagement_rate),
    url: `https://www.tiktok.com/@jjayallday/video/${video.video_id}`,
  };
}

export default function CalendarPage() {
  const [viewMode, setViewMode] = useState<"Year" | "Month">("Month");
  const [selectedDay, setSelectedDay] = useState(bangkokToday().day);
  const [activeYear, setActiveYear] = useState(bangkokToday().year);
  const [activeMonthIndex, setActiveMonthIndex] = useState(bangkokToday().month - 1);
  const [videos, setVideos] = useState<CalendarVideoItem[]>([]);
  const [yearMonthlyStats, setYearMonthlyStats] = useState<YearMonthStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setVideos([]);
      setYearMonthlyStats([]);
      try {
        const result = await getCalendarData("jjayallday", activeYear, activeMonthIndex + 1);
        if (cancelled) return;
        if (!result?.data) throw new Error("Calendar unavailable");
        setVideos(result.data.videos || []);
        setYearMonthlyStats(result.data.yearMonthlyStats || []);
        setError(null);
      } catch {
        if (!cancelled) setError("โหลดปฏิทินไม่สำเร็จ กรุณาลองใหม่");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [activeYear, activeMonthIndex, retry]);

  const videosByDay = useMemo(() => {
    const grouped: Record<number, CalendarVideoItem[]> = {};
    for (const video of videos) (grouped[video.post_day] ||= []).push(video);
    return grouped;
  }, [videos]);
  const totalDays = new Date(activeYear, activeMonthIndex + 1, 0).getDate();
  const firstWeekday = new Date(activeYear, activeMonthIndex, 1).getDay();
  const day = Math.min(selectedDay, totalDays);
  const today = bangkokToday();
  const currentMonth = today.year === activeYear && today.month === activeMonthIndex + 1;
  const activeVideos = viewMode === "Year" ? videos : videosByDay[day] || [];
  const totalViews = sumMetrics(activeVideos.map(video=>video.views));
  const totalLikes = sumMetrics(activeVideos.map(video=>video.likes));
  const dateLabel = `${viewMode === "Month" ? `${day} ` : ""}${months[activeMonthIndex]} ${activeYear + 543}`;

  function navigate(direction: number) {
    setLoading(true);
    setError(null);
    if (viewMode === "Year") setActiveYear(year => year + direction);
    else {
      const next = new Date(activeYear, activeMonthIndex + direction, 1);
      setActiveYear(next.getFullYear());
      setActiveMonthIndex(next.getMonth());
    }
  }

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar><h1 className="page-title">ปฏิทินการเผยแพร่</h1></Topbar>
        <main id="main-content" tabIndex={-1} className="flex-1 space-y-6 px-4 py-7 pb-24 sm:px-6 lg:px-10 lg:pb-8">
          <section aria-label="ปฏิทินคลิป" className="min-w-0 rounded-[20px] border border-border bg-card p-3 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="mr-2 text-lg font-semibold">{viewMode === "Year" ? activeYear + 543 : `${months[activeMonthIndex]} ${activeYear + 543}`}</h2>
                <button type="button" aria-label="ช่วงเวลาก่อนหน้า" onClick={() => navigate(-1)} className="calendar-control"><ChevronLeft size={18} /></button>
                <button type="button" aria-label="ช่วงเวลาถัดไป" onClick={() => navigate(1)} className="calendar-control"><ChevronRight size={18} /></button>
                <button type="button" onClick={() => { setActiveYear(today.year); setActiveMonthIndex(today.month - 1); setSelectedDay(today.day); }} className="calendar-control px-3">วันนี้</button>
              </div>
              <div role="group" aria-label="มุมมองปฏิทิน" className="flex gap-1">
                {((IS_STAGING_V2 && !yearMonthlyStats.length && viewMode !== "Year" ? ["Month"] : ["Month", "Year"]) as ("Month" | "Year")[]).map(mode => <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}
                  className={`min-h-11 rounded-lg px-4 text-sm font-medium transition-colors ${viewMode === mode ? "bg-action text-white" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}>{mode === "Month" ? "เดือน" : "ปี"}</button>)}
              </div>
            </div>
            <div role="status" className="min-h-9 pt-3 text-sm text-muted-foreground">{loading ? "กำลังโหลดปฏิทิน…" : !error ? "เลือกวันหรือเดือนเพื่อดูคลิป • เวลาไทย" : ""}</div>
            {error && <div className="py-3"><LoadError message={error} retrying={loading} onRetry={() => setRetry(value => value + 1)} /></div>}
            <div aria-busy={loading} inert={loading || !!error} className={loading || error ? "opacity-40" : ""}>
              {viewMode === "Year" ? <div className="grid gap-3 pt-3 sm:grid-cols-2 xl:grid-cols-3">
                {months.map((month, index) => {
                  const stat = yearMonthlyStats.find(item => item.month === index + 1);
                  return <button key={month} type="button" aria-pressed={activeMonthIndex === index} aria-label={`${month} ${activeYear + 543}${!loading && !error ? ` ${stat?.videoCount || 0} คลิป` : ""}`}
                    onClick={() => { if (index !== activeMonthIndex) { setLoading(true); setError(null); setActiveMonthIndex(index); } }}
                    className={`rounded-lg p-4 text-left transition-colors ${activeMonthIndex === index ? "bg-secondary ring-1 ring-primary" : "hover:bg-secondary/60"}`}>
                    <span className="flex justify-between gap-3 text-sm"><span className="font-medium">{month}</span><span className="text-muted-foreground">{loading || error ? "—" : `${stat?.videoCount || 0} คลิป`}</span></span>
                    <span aria-hidden="true" className="mt-4 grid grid-cols-7 gap-1">
                      {Array.from({ length: new Date(activeYear, index + 1, 0).getDate() }, (_, offset) => <span key={offset} className={`h-2 rounded-sm ${stat?.activeDays.includes(offset + 1) ? "bg-chart-2" : "bg-secondary"}`} />)}
                    </span>
                  </button>;
                })}
              </div> : <>
                <div className="grid grid-cols-7 pt-4 pb-2 text-center text-xs text-muted-foreground">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
                <div className="grid grid-cols-7 overflow-hidden rounded-lg border border-border">
                  {Array.from({ length: Math.ceil((firstWeekday + totalDays) / 7) * 7 }, (_, index) => {
                    const cellDay = index - firstWeekday + 1;
                    if (cellDay < 1 || cellDay > totalDays) return <div key={index} aria-hidden="true" className="calendar-day bg-muted/40" />;
                    const clips = videosByDay[cellDay] || [];
                    const isToday = currentMonth && cellDay === today.day;
                    return <button key={index} type="button" aria-label={`${cellDay} ${months[activeMonthIndex]} ${activeYear + 543}${!loading && !error ? ` ${clips.length} คลิป` : ""}${isToday ? " วันนี้" : ""}`} aria-pressed={cellDay === day} onClick={() => setSelectedDay(cellDay)}
                      className={`calendar-day min-w-0 text-left transition-colors ${cellDay === day ? "bg-secondary ring-1 ring-inset ring-primary" : "hover:bg-secondary/60"}`}>
                      <span className={`self-start text-sm tabular-nums ${isToday ? "border-b-2 border-chart-2 font-semibold" : ""}`}>{cellDay}</span>
                      <span className="mt-2 block text-xs text-muted-foreground">{!loading && !error && clips.length > 0 ? <><span className="sm:hidden">{clips.length} คลิป</span><span className="hidden sm:block">{postedTime(clips[0])} • {compact(clips[0].views)} วิว</span></> : <span aria-hidden="true">&nbsp;</span>}</span>
                      {clips.length > 0 && <span className="mt-1 hidden truncate text-xs text-muted-foreground sm:block">{clips[0].caption || "ไม่มีคำบรรยาย"}</span>}
                      {clips.length > 1 && <span className="mt-1 hidden text-xs text-muted-foreground sm:block">อีก {clips.length - 1} คลิป</span>}
                    </button>;
                  })}
                </div>
              </>}
            </div>
          </section>
          {!loading && !error && <TopVideosCard videos={activeVideos.map(mapVideo)} viewAllHref={null}
            title={`คลิปที่เผยแพร่ ${dateLabel}`}
            subtitle={`${activeVideos.length} คลิป • ยอดวิวสะสม ${number(totalViews)} • ไลก์สะสม ${number(totalLikes)}`} />}
        </main>
      </div>
    </div>
  );
}
