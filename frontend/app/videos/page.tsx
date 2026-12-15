"use client";

import React, { useEffect, useState, useRef, useCallback } from "react";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { TopVideosCard, TopVideoItem } from "@/components/stats/top-videos-card";
import { LoadError } from "@/components/load-error";
import type { VideoItem } from "@/src/services/api";
import { API_BASE_URL } from "@/lib/config";

function formatNumber(num: number): string {
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toString();
}

function mapApiVideoToTopVideo(video: VideoItem, rank: number): TopVideoItem {
  const views = Number(video.views_count || 0);
  const likes = Number(video.likes_count || 0);
  const comments = Number(video.comments_count || 0);
  const shares = Number(video.shares_count || 0);
  const er = Number(video.engagement_rate || 0);

  const postedDate = video.posted_at ? new Date(video.posted_at) : null;
  const dateFormatted = postedDate?.toLocaleDateString("th-TH", {
    timeZone: "Asia/Bangkok",
    month: "short",
    day: "numeric",
    year: "numeric",
  }) ?? "ไม่ทราบวันเผยแพร่";
  const timeFormatted = postedDate?.toLocaleTimeString("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  }) ?? "—";

  const durSec = typeof video.duration === "number" ? video.duration : parseInt(video.duration) || 0;
  const durMins = Math.floor(durSec / 60);
  const durRemSec = durSec % 60;
  const durationFormatted = `${durMins.toString().padStart(2, "0")}:${durRemSec.toString().padStart(2, "0")}`;

  return {
    id: video.tiktok_video_id || String(rank),
    rank: rank,
    url: video.tiktok_video_id ? `https://www.tiktok.com/@jjayallday/video/${video.tiktok_video_id}` : undefined,
    title: video.caption || "ไม่มีคำบรรยาย",
    thumbnail: video.cover_url || "",
    duration: durationFormatted !== "00:00" ? durationFormatted : "—",
    date: dateFormatted,
    postedTime: timeFormatted,
    views: views,
    viewsFormatted: formatNumber(views),
    likes: formatNumber(likes),
    comments: formatNumber(comments),
    shares: formatNumber(shares),
    engagementRate: `${er.toFixed(2)}%`,
  };
}

export default function VideosPage() {
  const [videos, setVideos] = useState<TopVideoItem[]>([]);
  const [page, setPage] = useState<number>(0);
  const [hasMore, setHasMore] = useState<boolean>(true);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<{ page: number } | null>(null);

  const observerTarget = useRef<HTMLDivElement | null>(null);

  const activeRequest = useRef<AbortController | null>(null);

  const fetchVideosPage = useCallback(async (pageNum: number) => {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    if (pageNum === 1) setLoading(true);
    else setLoadingMore(true);

    try {
      const response = await fetch(
        `${API_BASE_URL}/analytics/videos/jjayallday?page=${pageNum}&limit=20&sortBy=views_count&order=DESC`,
        { signal: controller.signal },
      );
      if (!response.ok) throw new Error("Video page unavailable");
      const result = await response.json();
      if (!Array.isArray(result.data)) throw new Error("Invalid video response");
      if (controller.signal.aborted) return;

      const mapped: TopVideoItem[] = result.data.map((item: VideoItem, index: number) =>
        mapApiVideoToTopVideo(item, (pageNum - 1) * 20 + index + 1));
      setVideos(previous => {
        if (pageNum === 1) return mapped;
        const existing = new Set(previous.map(video => video.id));
        return [...previous, ...mapped.filter(video => !existing.has(video.id))];
      });
      if (result.pagination) setTotalCount(result.pagination.total ?? 0);
      setHasMore(mapped.length > 0 && (result.pagination
        ? result.pagination.page < result.pagination.totalPages
        : mapped.length === 20));
      // Advance only after a successful response. Retry keeps the same page.
      setPage(pageNum);
      setError(null);
    } catch {
      if (!controller.signal.aborted) setError({ page: pageNum });
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void fetchVideosPage(1); });
    return () => {
      cancelled = true;
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [fetchVideosPage]);

  useEffect(() => {
    if (!hasMore || loading || loadingMore || error) return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) void fetchVideosPage(page + 1);
    }, { threshold: 0.5 });
    const target = observerTarget.current;
    if (target) observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, error, page, fetchVideosPage]);

  return (
    <div className="flex min-h-svh bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar rightContent={page > 0 && <span className="text-sm text-muted-foreground">{totalCount.toLocaleString("th-TH")} คลิปที่ติดตาม</span>} />
        <main id="main-content" tabIndex={-1} className="flex-1 space-y-6 px-4 py-7 pb-24 sm:px-6 lg:px-10 lg:pb-8">
          {loading && videos.length === 0 && <p role="status" className="py-12 text-sm text-muted-foreground">กำลังโหลดคลิป…</p>}
          {videos.length > 0 && <TopVideosCard videos={videos} library />}
          {error && <LoadError message={error.page === 1 ? "โหลดคลิปไม่สำเร็จ กรุณาลองใหม่" : "โหลดคลิปเพิ่มเติมไม่สำเร็จ รายการที่โหลดแล้วอยู่ด้านบน"}
            onRetry={() => void fetchVideosPage(error.page)} retrying={loading || loadingMore}
            retryLabel={error.page === 1 ? "ลองโหลดใหม่" : "ลองโหลดต่อ"} />}
          <div className="flex min-h-11 items-center justify-center py-4">
            {loadingMore ? <p role="status" className="text-sm text-muted-foreground">กำลังโหลดคลิปเพิ่มเติม…</p>
              : !error && page > 0 && hasMore ? <button type="button" onClick={() => void fetchVideosPage(page + 1)}
                className="min-h-11 rounded-lg border border-border bg-card px-5 text-sm hover:bg-secondary">โหลดเพิ่ม</button>
              : !error && page > 0 && !hasMore && <p className="text-sm text-muted-foreground">แสดงครบแล้ว ({videos.length.toLocaleString("th-TH")} คลิป)</p>}
          </div>
          {!error && hasMore && page > 0 && <div ref={observerTarget} aria-hidden="true" className="h-px" />}
          {!loading && !error && page > 0 && videos.length === 0 && <TopVideosCard videos={[]} library />}
        </main>
      </div>
    </div>
  );
}
