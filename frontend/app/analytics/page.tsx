import { InsightsView } from "@/components/insights-view";
import { Sidebar } from "@/components/sidebar";

export default function AnalyticsPage() {
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <InsightsView />
  </div>;
}
