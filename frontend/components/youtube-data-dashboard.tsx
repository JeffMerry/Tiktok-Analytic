import Link from "next/link";
import { Pool } from "pg";
import { DashboardPlatformSwitch } from "@/components/dashboard-platform-switch";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { isAnalyticsPreview, isYouTubeProductionEnabled } from "@/lib/analytics-preview";

type Snapshot = {
  video_id: string; title: string | null; published_date: string | null; record_date: string;
  views: string | null; likes: string | null; comments: string | null;
};

const pageSize = 30;
let pool: Pool | undefined;
const numberFormat = new Intl.NumberFormat("th-TH");
const count = (value: string | null) => value === null ? "—" : numberFormat.format(BigInt(value));

async function readPage(page: number): Promise<Snapshot[]> {
  const production = isYouTubeProductionEnabled();
  if (!production && !isAnalyticsPreview()) throw new Error("YouTube dashboard unavailable");
  if (!pool) {
    const url = new URL((production ? process.env.YOUTUBE_PRODUCTION_READER_URL : process.env.YOUTUBE_PREVIEW_READER_URL) ?? "");
    const encodedCa = production ? process.env.YOUTUBE_PRODUCTION_READER_CA : process.env.YOUTUBE_PREVIEW_READER_CA;
    const ca = Buffer.from(encodedCa ?? "", "base64").toString("utf8");
    const expectedRole = production ? "youtube_snapshot_production" : "youtube_snapshot_preview";
    if (url.protocol !== "postgresql:" || !/^[a-z0-9.-]+(?:\.supabase\.co|\.pooler\.supabase\.com)$/.test(url.hostname) ||
        !new RegExp(`^${expectedRole}(?:\\.[a-z0-9]+)?$`).test(url.username) || url.pathname !== "/postgres" ||
        !url.password || url.search || url.hash || !ca.includes("-----BEGIN CERTIFICATE-----")) {
      throw new Error("YouTube reader configuration invalid");
    }
    pool = new Pool({ host: url.hostname, port: Number(url.port || 5432), user: url.username,
      password: decodeURIComponent(url.password), database: "postgres",
      ssl: { ca, rejectUnauthorized: true, servername: url.hostname },
      connectionTimeoutMillis: 5000, statement_timeout: 6000, idleTimeoutMillis: 5000, max: 1, allowExitOnIdle: true });
    pool.on("error", () => { /* The next request can open a new connection. */ });
  }
  const { rows } = await pool.query<Snapshot>(
    "SELECT video_id,title,published_date,record_date,views,likes,comments FROM youtube_data_preview.jjayallday_latest " +
    "ORDER BY published_date DESC NULLS LAST,video_id LIMIT $1 OFFSET $2", [pageSize + 1, (page - 1) * pageSize],
  );
  return rows;
}

export async function YouTubeDataDashboard({ page }: { page: number }) {
  const snapshots = await readPage(page).catch(() => null);
  const pageHref = (value: number) => "/?platform=youtube&page=" + value;
  return <div className="flex min-h-svh bg-background">
    <Sidebar />
    <div className="flex min-w-0 flex-1 flex-col">
      <Topbar rightContent={<DashboardPlatformSwitch selected="youtube" />}>
        <h1 className="page-title">ภาพรวมช่อง YouTube</h1>
      </Topbar>
      <main id="main-content" tabIndex={-1} className="flex-1 space-y-6 px-4 py-7 pb-24 sm:px-6 lg:px-10">
        <section className="rounded-2xl border border-border bg-card">
          <div className="border-b border-border p-5">
            <h2 className="text-lg font-semibold">เจออเดย์ <span className="text-muted-foreground">@jjayallday</span></h2>
            <p className="mt-1 text-sm text-muted-foreground">สถิติคลิปล่าสุดจาก YouTube Data API</p>
          </div>
          {snapshots === null ? <p className="p-5 text-sm" role="alert">โหลดสถิติ YouTube ไม่สำเร็จ</p> :
            snapshots.length === 0 ? <p className="p-5 text-sm">ไม่มีสถิติคลิปในหน้านี้</p> :
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-border text-left text-muted-foreground">
                    {["คลิป", "วันเผยแพร่", "วันที่เก็บสถิติ", "วิว", "ไลก์", "คอมเมนต์"].map(field =>
                      <th key={field} className="whitespace-nowrap px-5 py-3" scope="col">{field}</th>)}
                  </tr></thead>
                  <tbody>{snapshots.slice(0, pageSize).map(row => <tr key={row.video_id} className="border-b border-border last:border-0">
                    <td className="min-w-48 px-5 py-3"><a className="hover:underline" href={"https://www.youtube.com/watch?v=" + encodeURIComponent(row.video_id)}>{row.title ?? row.video_id}</a></td>
                    <td className="whitespace-nowrap px-5 py-3">{row.published_date ?? "—"}</td>
                    <td className="whitespace-nowrap px-5 py-3">{row.record_date}</td>
                    {[row.views, row.likes, row.comments].map((value, index) =>
                      <td key={index} className="px-5 py-3 tabular-nums">{count(value)}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>}
        </section>
        {snapshots && (page > 1 || snapshots.length > pageSize) && <nav aria-label="หน้ารายการคลิป" className="flex gap-5 text-sm">
          {page > 1 && <Link className="underline" href={pageHref(page - 1)}>ก่อนหน้า</Link>}
          {snapshots.length > pageSize && <Link className="underline" href={pageHref(page + 1)}>ถัดไป</Link>}
        </nav>}
      </main>
    </div>
  </div>;
}
