import axios from 'axios';
import { API_BASE_URL } from '../../lib/config';
import type { Metric } from '../../lib/metrics';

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

// ดึงข้อมูลปฏิทินคลิปตามเดือน/ปี
export const getCalendarData = async (
  username: string,
  year: number,
  month: number,
  signal?: AbortSignal
): Promise<CalendarResponse> => {
  const res = await axios.get(`${API_BASE_URL}/analytics/calendar/${username}`, {
    params: { year, month }, signal
  });
  return res.data;
};

