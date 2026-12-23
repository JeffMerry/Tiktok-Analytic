import { connection } from "next/server";
import { CalendarView } from "@/components/calendar-view";
import { Sidebar } from "@/components/sidebar";

export default async function CalendarPage() {
  // "Today" must be the day of the visit, not the day the site was built.
  await connection();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <CalendarView today={today} />
  </div>;
}
