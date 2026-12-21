import axios from 'axios';
import type { OverviewReport } from '../../components/overview-dashboard';
import { API_BASE_URL, IS_STAGING_V2, IS_STAGING_SERVING } from '../../lib/config';
import { type Metric, metricRatio, sumMetrics } from '../../lib/metrics';

export interface ChannelProfile {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string;
  isVerified: boolean;
  followers: number;
  likes: number;
  videoCount: number;
}

export interface ChannelMetrics {
  totalVideosTracked: number;
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  avgViewsPerVideo: number;
  avgEngagementRate: number;
}

export interface TopVideo {
  tiktok_video_id: string;
  caption: string;
  views_count: number;
  likes_count: number;
  engagement_rate: string;
  posted_at: string;
}

export interface ChannelAnalyticsResponse {
  status: string;
  data: {
    profile: ChannelProfile;
    metrics: ChannelMetrics;
    topVideo: TopVideo | null;
  };
}

export interface VideoItem {
  id?: number | string;
  tiktok_video_id: string;
  caption: string;
  cover_url: string;
  duration: number | null;
  views_count: Metric;
  likes_count: Metric;
  comments_count: Metric;
  shares_count: Metric;
  engagement_rate: Metric;
  posted_at: string | null;
}

export interface CalendarVideoItem {
  id: number | string;
  video_id: string;
  caption: string;
  cover_url: string;
  duration: number | null;
  posted_at: string | null;
  post_day: number;
  post_time: string;
  views: Metric;
  likes: Metric;
  comments: Metric;
  shares: Metric;
  engagement_rate: Metric;
}

export interface YearMonthStat {
  month: number;
  videoCount: number;
  activeDays: number[];
}

export interface CalendarResponse {
  status: string;
  data: {
    year: number;
    month: number;
    yearMonthlyStats?: YearMonthStat[];
    summary: {
      totalVideos: number;
      totalViews: Metric;
      totalLikes: Metric;
    };
    videos: CalendarVideoItem[];
  };
}

// 1. ดึงข้อมูลสรุปภาพรวมช่อง
export const getChannelAnalytics = async (username: string): Promise<ChannelAnalyticsResponse | { status: string; apiVersion: 2; data: OverviewReport }> => {
  const res = await axios.get(`${API_BASE_URL}/analytics/channel/${username}`);
  assertV2(res.data);
  return res.data;
};

// 2. ดึงรายการวิดีโอ
export const getChannelVideos = async (
  username: string, 
  sortBy: string = 'views_count', 
  page: number = 1
) => {
  const res = await axios.get(`${API_BASE_URL}/analytics/videos/${username}`, {
    params: { sortBy, order: 'DESC', limit: 10, page }
  });
  return videoPageData(res.data);
};

// 3. ดึงข้อมูลปฏิทินคลิปตามเดือน/ปี
export const getCalendarData = async (
  username: string,
  year: number,
  month: number,
  signal?: AbortSignal
): Promise<CalendarResponse> => {
  const res = await axios.get(`${API_BASE_URL}/analytics/calendar/${username}`, {
    params: { year, month }, signal
  });
  assertV2(res.data);
  if (!IS_STAGING_V2 || res.data.apiVersion !== 2) return res.data;
  const data = res.data.data;
  if (!data || !Array.isArray(data.videos)) throw new Error('Invalid calendar response');
  return { ...res.data, data: { ...data, videos: data.videos.map((raw: V2Video) => {
    const v = adaptV2Video(raw);
    return { id: raw.id, video_id: raw.video_id, caption: v.caption, cover_url: v.cover_url,
      duration: v.duration, posted_at: v.posted_at, post_day: raw.posted_date ? Number(raw.posted_date.slice(-2)) : 0, post_time: '',
      views: v.views_count, likes: v.likes_count, comments: v.comments_count, shares: v.shares_count, engagement_rate: v.engagement_rate };
  }) } };
};

export interface V2Video {
  id: string; video_id: string; caption: string | null; cover_url: string | null;
  duration: number | string | null; posted_at: string | null; posted_date: string | null;
  latest: { views: Metric; likes: Metric; comments: Metric; shares: Metric } | null;
}
export function assertV2(value: { apiVersion?: unknown; serving?: unknown; stagingLegacyTikTok?: unknown }) {
  if(IS_STAGING_SERVING){
    const state=value.serving as {mode?:unknown;epoch?:unknown;readOnly?:unknown}|undefined;
    if(!state||!['legacy','v2'].includes(state.mode as string)||value.apiVersion!==(state.mode==='v2'?2:1)||typeof state.epoch!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(state.epoch)||state.mode==='legacy'&&state.readOnly!==true)throw new Error('Verified serving response required');
    return;
  }
  if (IS_STAGING_V2 && value.apiVersion !== 2 && value.stagingLegacyTikTok !== true) throw new Error('API v2 response required');
}
export function adaptV2Video(video: V2Video): VideoItem {
  if (!video.id || !video.video_id) throw new Error('Invalid v2 video');
  const m = video.latest;
  return { id: video.id, tiktok_video_id: video.video_id, caption: video.caption ?? '',
    cover_url: video.cover_url ?? '', duration: video.duration == null || !Number.isFinite(Number(video.duration)) || Math.abs(Number(video.duration)) > Number.MAX_SAFE_INTEGER ? null : Number(video.duration),
    posted_at: video.posted_at, views_count: m?.views ?? null, likes_count: m?.likes ?? null,
    comments_count: m?.comments ?? null, shares_count: m?.shares ?? null,
    engagement_rate: m?.views == null ? null : metricRatio(sumMetrics([m?.likes ?? null, m?.comments ?? null, m?.shares ?? null]), m?.views ?? null) };
}
export function videoPageData(result: { apiVersion?: unknown; serving?: unknown; stagingLegacyTikTok?: unknown; data: unknown; pagination?: unknown }) {
  assertV2(result);
  const v2=IS_STAGING_V2&&result.apiVersion===2;
  const page = (v2 ? result.data : result) as { data: VideoItem[] | V2Video[]; pagination?: { total: Metric; page: number; totalPages: Metric } };
  if (!page || !Array.isArray(page.data)) throw new Error('Invalid video response');
  return { ...page, data: v2 ? (page.data as V2Video[]).map(adaptV2Video) : page.data as VideoItem[] };
}
