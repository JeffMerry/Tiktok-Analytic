"use client";

import React from "react";
import Link from "next/link";
import { Play, ArrowRight } from "lucide-react";

export interface TopVideoItem {
    id: string;
    rank: number;
    title: string;
    thumbnail: string;
    duration: string;
    date: string;
    postedTime: string;
    views:number;
    viewsFormatted: string;
    likes: string;
    comments: string;
    shares: string;
    engagementRate: string;
}
interface TopVideosCardProps {
  videos?: TopVideoItem[];
  viewAllHref?: string;
  onViewAll?: () => void;
}

export function TopVideosCard({
  videos = [],
  viewAllHref = "/videos",
  onViewAll,
}: TopVideosCardProps) {
  // คำนวณ View สูงสุดเพื่อสร้าง Progress Bar ที่ได้สัดส่วน
  const maxViews = Math.max(...videos.map((v) => v.views), 1);

  return (
    <div className="w-full bg-[#10131a] border border-zinc-800/80 rounded-2xl p-4 sm:p-5 text-zinc-100 shadow-xl overflow-hidden">
      {/* Card Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 shrink-0">
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-white tracking-wide">
              วิดีโอเรียงตามยอดวิวสะสม
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              สถิติล่าสุดของคลิปที่ติดตามในระบบ · เวลาโพสต์เป็นเวลาไทย
            </p>
          </div>
        </div>
        {onViewAll ? (
          <button
            onClick={onViewAll}
            className="self-start sm:self-auto inline-flex items-center gap-2 px-4 py-2 rounded-full border border-zinc-700/80 bg-zinc-900/60 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
          >
            View all videos
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        ) : (
          <Link
            href={viewAllHref}
            className="self-start sm:self-auto inline-flex items-center gap-2 px-4 py-2 rounded-full border border-zinc-700/80 bg-zinc-900/60 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
          >
            View all videos
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        )}
      </div>
      {/* Table Section */}
      <div className="w-full overflow-x-auto pb-1">
        <table className="w-full min-w-[480px] sm:min-w-[540px] text-left border-collapse">
          <thead>
            <tr className="text-[10px] sm:text-[11px] font-medium text-zinc-400 border-b border-zinc-800/60">
              <th className="py-2 px-1 w-5 text-center">#</th>
              <th className="py-2 px-1 min-w-[160px]">Video</th>
              <th className="py-2 px-1">Views</th>
              <th className="py-2 px-1">Likes</th>
              <th className="py-2 px-1">Comments</th>
              <th className="py-2 px-1">Shares</th>
              <th className="py-2 px-1 text-right">Engagement rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/40 text-[11px]">
            {videos.length === 0 && (
              <tr><td colSpan={7} className="py-8 text-center text-sm text-zinc-400">ยังไม่มีข้อมูลวิดีโอ</td></tr>
            )}
            {videos.map((video) => {
              const viewPercentage = Math.min(
                100,
                Math.round((video.views / maxViews) * 100)
              );
              return (
                <tr
                  key={video.id}
                  className="hover:bg-zinc-800/30 transition-colors group"
                >
                  {/* Rank */}
                  <td className="py-2.5 px-1 text-center text-zinc-300 font-medium text-xs sm:text-sm">
                    {video.rank}
                  </td>
                  {/* Video Thumbnail (Vertical 9:16 TikTok style) & Details */}
                  <td className="py-2.5 px-1 sm:px-2">
                    <div className="flex items-center gap-2.5">
                      {/* Vertical Thumbnail - Perfect Compact Fit */}
                      <div className="relative w-9 h-13 sm:w-10 sm:h-14 rounded-md overflow-hidden shrink-0 bg-zinc-900 border border-zinc-800 shadow-xs group-hover:border-zinc-700 transition-colors">
                        {/* TikTok cover URLs are remote and can expire; use the existing browser fallback. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={video.thumbnail}
                          alt={video.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          onError={(e) => {
                            // Fallback ถ้า URL รูปภาพหมดอายุหรือโหลดไม่ได้
                            (e.target as HTMLImageElement).src =
                              "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&h=600&q=90";
                          }}
                        />
                        <span className="absolute bottom-0.5 right-0.5 bg-black/85 text-[8px] sm:text-[8.5px] font-mono text-zinc-200 px-0.5 py-0.2 rounded leading-none font-medium">
                          {video.duration}
                        </span>
                      </div>
                      {/* Info */}
                      <div className="min-w-0 flex-1">
                        <h4 className="text-xs sm:text-sm font-medium text-zinc-100 truncate max-w-[110px] min-[420px]:max-w-[160px] sm:max-w-[220px]">
                          {video.title}
                        </h4>
                        <p className="text-[10px] sm:text-[11px] text-zinc-400 mt-0.5 truncate">
                          {video.date} <span className="mx-0.5">•</span> {video.postedTime}
                        </p>
                      </div>
                    </div>
                  </td>
                  {/* Views + Cyan Progress Bar */}
                  <td className="py-2.5 px-1.5 sm:px-2 align-middle">
                    <div className="w-16 sm:w-20">
                      <div className="text-xs sm:text-sm font-semibold text-zinc-100 mb-1">
                        {video.viewsFormatted}
                      </div>
                      <div className="w-full bg-zinc-800/80 rounded-full h-1 overflow-hidden">
                        <div
                          className="bg-cyan-400 h-full rounded-full transition-all duration-500"
                          style={{ width: `${viewPercentage}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  {/* Likes */}
                  <td className="py-2.5 px-1.5 sm:px-2 text-zinc-200 font-medium align-middle whitespace-nowrap text-xs sm:text-sm">
                    {video.likes}
                  </td>
                  {/* Comments */}
                  <td className="py-2.5 px-1.5 sm:px-2 text-zinc-200 font-medium align-middle whitespace-nowrap text-xs sm:text-sm">
                    {video.comments}
                  </td>
                  {/* Shares */}
                  <td className="py-2.5 px-1.5 sm:px-2 text-zinc-200 font-medium align-middle whitespace-nowrap text-xs sm:text-sm">
                    {video.shares}
                  </td>
                  {/* Engagement Rate */}
                  <td className="py-2.5 px-1.5 sm:px-2 text-emerald-400 font-semibold text-right align-middle whitespace-nowrap text-xs sm:text-sm">
                    {video.engagementRate}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
