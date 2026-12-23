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
