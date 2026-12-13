"use client";

import { ProfileCard } from "./profile-card";
import { FollowersCard } from "./followers-card";
import { ViewsCard } from "./views-card";
import { LikesCard } from "./likes-card";
import { EngagementCard } from "./engagement-card";

export interface ChannelOverviewData {
  profile: {
    displayName?: string;
    username: string;
    avatarUrl?: string;
    isVerified?: boolean;
    followers: number;
    likes: number;
    videoCount?: number;
    category?: string;
    tags?: string;
    profileUrl?: string;
  };
  metrics: {
    totalViews: number;
    avgViewsPerVideo?: number;
    totalLikes: number;
    totalComments?: number;
    totalShares?: number;
    totalVideosTracked?: number;
    avgEngagementRate: number;
    followersChange?: number | null;
    viewsChange?: number | null;
    likesChange?: number | null;
    engagementChange?: number | null;
    comparisonText?: string;
    followersSparkline?: number[];
    likesSparkline?: number[];
    viewsSparkline?: (number | null)[];
    engagementSparkline?: number[];
  };
}

interface StatCardsGridProps {
  data: ChannelOverviewData;
  selectedPeriod?: string;
  onPeriodChange?: (period: string) => void;
  isRefreshing?: boolean;
  refreshSuccess?: boolean;
  onRefresh?: () => void;
}

export function StatCardsGrid({
  data,
  selectedPeriod,
  onPeriodChange,
  isRefreshing,
  refreshSuccess,
  onRefresh,
}: StatCardsGridProps) {
  const { profile, metrics } = data;

  return (
    <div className="space-y-4">
      {/* 1. Channel Profile Banner */}
      <ProfileCard
        displayName={profile.displayName}
        username={profile.username}
        avatarUrl={profile.avatarUrl}
        isVerified={profile.isVerified ?? false}
        category={profile.category}
        tags={profile.tags}
        profileUrl={profile.profileUrl}
        videoCount={profile.videoCount}
        selectedPeriod={selectedPeriod}
        onPeriodChange={onPeriodChange}
        isRefreshing={isRefreshing}
        refreshSuccess={refreshSuccess}
        onRefresh={onRefresh}
      />

      {/* 2. 4-Column Stat Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <FollowersCard
          followers={profile.followers}
          change={metrics.followersChange ?? null}
          comparisonText={metrics.comparisonText ?? "ยอดสะสมปัจจุบัน"}
          sparklineData={metrics.followersSparkline}
        />
        <ViewsCard
          totalViews={metrics.totalViews}
          avgViews={metrics.avgViewsPerVideo}
          change={metrics.viewsChange ?? null}
          comparisonText={metrics.comparisonText ?? "ยอดสะสมปัจจุบัน"}
          sparklineData={metrics.viewsSparkline?.every(value => value !== null) ? metrics.viewsSparkline as number[] : []}
        />
        <LikesCard
          likes={profile.likes}
          change={metrics.likesChange ?? null}
          comparisonText={metrics.comparisonText ?? "ยอดสะสมปัจจุบัน"}
          sparklineData={metrics.likesSparkline}
        />
        <EngagementCard
          rate={metrics.avgEngagementRate}
          change={metrics.engagementChange ?? null}
          comparisonText={"ER เฉลี่ยจากสถิติล่าสุดของคลิปที่ติดตาม"}
          fromValueText={"ER เฉลี่ยจากสถิติล่าสุดของคลิปที่ติดตาม"}
          sparklineData={metrics.engagementSparkline}
        />
      </div>
    </div>
  );
}


