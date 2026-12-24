# TikTok Analytic

แดชบอร์ดสถิติช่อง `@jjayallday` บน TikTok และ YouTube

## ภาพรวมระบบ (อ่านส่วนนี้ก่อน)

ทุกแพลตฟอร์มใช้ sync engine และตารางชุดเดียวกัน (schema `social`)

**TikTok**
1. `backend/` (Express + PostgreSQL บน Supabase) ดึงข้อมูลจาก TikWM ผ่าน RapidAPI ทุกวันเวลา 00:05 น. (เวลาไทย) หรือเมื่อผู้ดูแลกดอัปเดต
   - `collectors/tiktok.ts` เรียก API (แพลตฟอร์มอื่นจะเพิ่มเป็นไฟล์ใน `collectors/` ตาม `Collector` ใน `services/syncTypes.ts`)
   - `services/syncService.ts` ลำดับขั้นตอนการ sync
   - `services/syncStore.ts` เขียนลง schema `social` (ตาราง `accounts`, `account_snapshots`, `posts`, `post_snapshots`, `sync_state`, `sync_runs`)
   - เก็บ snapshot วันละ 1 แถวต่อบัญชีและต่อโพสต์ ถ้า sync ซ้ำในวันเดียวกัน (เวลาไทย) แถวของวันนั้นจะถูกแทนที่
   - เลือกแหล่งข้อมูลด้วย `TIKTOK_COLLECTOR`:
     - `rapidapi` (ค่าเริ่มต้น): TikWM ผ่าน RapidAPI ตัวเลขตรง แต่ใช้ quota ของแผน (แผนฟรี 300 request/เดือน)
     - `public`: `collectors/tiktokPublic.ts` ไม่ใช้ RapidAPI ดึงผู้ติดตามและไลก์รวมจากหน้า creator embed ของ TikTok (`/embed/@ช่อง`) และดึงคลิปด้วย yt-dlp
       - วิว ไลก์ ผู้ติดตาม และไลก์รวม ถูกปัดเศษแบบหน้าเว็บ TikTok (เช่น 342.1K) และบันทึกไว้ใน `extra.rounded` ส่วนคอมเมนต์ แชร์ บันทึก ตรง
       - ไม่มีจำนวนคลิปของช่อง (`posts_count` เป็น `null`)
       - ทุกวันดึง 90 คลิปล่าสุด และดึงทั้งช่องทุก `TIKTOK_PUBLIC_FULL_SCAN_HOURS` ชั่วโมง (ค่าเริ่มต้น 168 = สัปดาห์ละครั้ง) ถ้าการดึงทั้งช่องโดน 429 จะลองใหม่วันถัดไป
       - ต้องติดตั้ง yt-dlp บนเซิร์ฟเวอร์ (หรือตั้ง `YTDLP_PATH`) และควรอัปเดตทุกวันด้วย `yt-dlp -U`
       - ไม่มีการหลบระบบกันบอตของ TikTok แต่มีกลไกลดโอกาสโดนจำกัดความถี่ 4 อย่าง:
         1. โดน 429 แล้วพักทั้งระบบ 6 ชม. ถ้าโดนซ้ำติดกันพัก 12 และ 24 ชม. (ตาราง `social.upstream_cooldowns`) ระหว่างพักไม่ส่ง request ไป TikTok เลย แม้รีสตาร์ทหรือกดอัปเดต
         2. ปุ่มอัปเดตเองดึงรายการคลิปได้ไม่เกินทุก 6 ชม. ระหว่างนั้นอัปเดตแค่โปรไฟล์
         3. เว้นระยะแบบสุ่ม: 3–10 วินาทีระหว่างหน้าโปรไฟล์กับรายการคลิป และ 4–8 วินาทีระหว่างหน้าของ yt-dlp (สุ่มใหม่ทุกครั้งที่ดึง)
         4. รอบประจำวันเริ่มช้ากว่าเวลาที่ตั้งแบบสุ่ม 0–`SYNC_START_JITTER_MINUTES` นาที (ค่าเริ่มต้น 60 ในโหมดนี้)
   - **แนะนำ: `TIKTOK_COLLECTOR=rapidapi` + `TIKTOK_PUBLIC_FALLBACK=1`** ใช้ RapidAPI เป็นหลัก (เลขจริงทุกตัว) และใช้โหมด public เฉพาะวันที่ RapidAPI ใช้ไม่ได้ (429, ล่ม, ตอบผิดรูปแบบ, โควตาหมด)
     - วันนั้นดึงโปรไฟล์และคลิปล่าสุดแบบปัดเศษ, run เป็น `partial` รหัส `FALLBACK_SOURCE` และไม่แตะ cursor ของการไล่คลิปเก่า
     - ช่องที่ไม่พบหรือเปลี่ยนชื่อจะไม่สลับไปใช้ตัวสำรอง
     - เหตุผลที่ไม่ใช้ public เป็นหลัก: TikTok ปัดยอดวิวจากฝั่งเซิร์ฟเวอร์ (ทีละ 100 ถ้าต่ำกว่า 1 ล้าน และทีละ 100,000 ถ้าเกิน) ทั้งรายการคลิป หน้าคลิป และ embed ทำให้ยอดวิวเพิ่มรายวันของคลิปใหญ่ใช้ไม่ได้
       - การดึงข้อมูลจากหน้าเว็บขัดกับข้อตกลงการใช้งานของ TikTok ให้ใช้โดยรับความเสี่ยงนี้
2. `routes/analytics.ts`, `services/overviewModel.ts`, `services/growth.ts` คำนวณรายงานจากตารางเหล่านั้น
   - ตารางเดิม (`channels`, `channel_daily_stats`, `videos`, `video_stats`) ยังอยู่ในฐานข้อมูลแต่แอปไม่อ่านหรือเขียนแล้ว
3. `frontend/` (Next.js) เรียก API นี้ผ่าน `NEXT_PUBLIC_API_URL`

**YouTube**
1. `collectors/youtube.ts` ดึงข้อมูลจาก YouTube Data API v3 ผ่าน sync engine เดียวกับ TikTok
   - เปิดเมื่อตั้ง `YOUTUBE_API_KEY` ใน backend ถ้าไม่ตั้ง YouTube จะไม่ sync
   - sync อัตโนมัติวันละครั้ง และอ่านคลิปทุกคลิปของช่องในรอบเดียว (ใช้ quota ประมาณ 2 หน่วยต่อ 50 คลิป จาก 10,000 หน่วยต่อวัน)
   - เก็บข้อมูลไว้ 29 วันตามนโยบาย YouTube API: `social.purge_expired()` ลบข้อมูลที่เก่ากว่านั้นหลัง sync ทุกวัน และ API ไม่ส่งข้อมูลที่หมดอายุแม้ยังไม่ถูกลบ
   - YouTube ไม่มีจำนวนแชร์และบันทึก จึงเป็น `null`
2. `routes/social.ts` ให้ข้อมูลทุกแพลตฟอร์ม:
   - `GET /api/social/:platform/:handle` สรุปบัญชีและประวัติรายวัน
   - `GET /api/social/:platform/:handle/posts?page=&sortBy=published_at|views|likes|comments&order=` รายการคลิปพร้อมสถิติล่าสุด
   - `POST /api/track/:platform/:handle` (ต้องใช้ `SYNC_API_TOKEN`) สั่งอัปเดตทันที และ `GET /api/sync/:platform/:handle` ดูสถานะ
3. `frontend/components/youtube-data-dashboard.tsx` อ่าน API นี้ เปิดจากลิงก์ "รายการวิดีโอ" ในภาพรวม (`/?platform=youtube&handle=...`) ส่วน `YOUTUBE_HANDLE` ใช้กับลิงก์เก่าที่ไม่ระบุ handle เท่านั้น

**หลายช่อง (creators)**
1. `social.creators` คือช่องหนึ่งช่องที่มีบัญชีในแต่ละแพลตฟอร์ม และ `social.accounts.creator_id` บอกว่าบัญชีเป็นของช่องใด
2. รายงานทุกหน้ารับ `?creator=<slug>` ถ้าไม่ระบุหรือไม่พบ จะใช้ช่องแรก `GET /api/social/creators` ให้รายชื่อช่อง หน้าเว็บจำช่องที่เลือกใน cookie `beenoi-channel` และซ่อนตัวสลับเมื่อมีช่องเดียว
3. เพิ่มช่องใหม่ (ทำทีละบัญชี):
   - เริ่มเก็บข้อมูลด้วย `POST /api/track/:platform/:handle` หรือ `npm run import:apify` บัญชีใหม่ยังไม่มีช่อง จึงยังไม่แสดงบนเว็บ แต่จะถูก sync ทุกวัน
   - ตรวจชื่อและตัวเลขที่ `GET /api/social/:platform/:handle`
   - ให้ขึ้นเว็บด้วย `npm run account:assign -- <slug> <platform> <handle> "<ชื่อช่อง>"` (ใส่ชื่อเฉพาะตอนสร้างช่อง)
4. ต้องรัน `npm run migrate` ก่อน deploy backend รุ่นนี้ ไม่เช่นนั้น backend จะไม่เริ่มทำงาน

**Instagram และ Facebook**
1. `collectors/instagram.ts` และ `collectors/facebook.ts` ดึงข้อมูลสาธารณะผ่าน actor ของ Apify (`collectors/apify.ts`) ไม่ใช้ token ของบัญชี IG หรือ Facebook
   - เปิดเมื่อตั้ง `APIFY_TOKEN` ใน backend ถ้าไม่ตั้งจะไม่ sync
   - Instagram: `apify/instagram-profile-scraper` สำหรับผู้ติดตามและจำนวนโพสต์, `apify/instagram-post-scraper` สำหรับโพสต์ล่าสุด `APIFY_INSTAGRAM_POSTS` โพสต์ (ค่าเริ่มต้น 12) ยอดวิวคือ `videoPlayCount` ไลก์ที่ถูกซ่อนเป็น `null`
   - Facebook: ผู้ติดตามอ่านจากหน้าเพจสาธารณะเอง (ฟรี เลขจริง), โพสต์ล่าสุด `APIFY_FACEBOOK_POSTS` โพสต์ (ค่าเริ่มต้น 6) ผ่าน `apify/facebook-posts-scraper` handle ของเพจแบบใหม่คือรหัสตัวเลข (เช่น `61556256427964`) ถ้าอ่านหน้าเพจไม่ได้ วันนั้นผู้ติดตามเป็น `null` และ run เป็น partial แต่โพสต์ยังบันทึก
   - sync วันละครั้งพร้อม TikTok ไม่ไล่หน้าเก่า และการกดอัปเดตเองภายใน 6 ชั่วโมงหลังรอบที่แล้วอัปเดตเฉพาะโปรไฟล์ เพื่อประหยัดเครดิต
   - ก่อนเรียก actor ทุกครั้งจะเช็กการใช้เครดิตของรอบบิล ถ้าเหลือไม่พอ (งบ `APIFY_MONTHLY_BUDGET_USD` หรือ limit ของแพ็กเกจ ลบ `APIFY_RESERVE_USD` ค่าเริ่มต้น 0.10) run จะ fail ด้วย `BUDGET_EXHAUSTED` และแต่ละ run ตั้ง `maxTotalChargeUsd` ไว้
   - ราคาแพ็กเกจฟรี (ธ.ค. 2026): โปรไฟล์ IG $0.0026, โพสต์ IG $0.0027, โพสต์ FB $0.005 ค่า sync รายวันตามค่าเริ่มต้นประมาณ $1.80 ต่อเดือน
   - การ scrape ขัดกับข้อตกลงของ Meta และ actor อาจหยุดทำงานเมื่อ Meta เปลี่ยนระบบ
2. โพสต์ย้อนหลังนำเข้าจาก dataset ที่ดาวน์โหลดจาก Apify: `npm run import:apify -- <instagram|facebook> <handle> <dataset.json>` บันทึกเป็น backfill run หนึ่งรอบ และสร้างบัญชีถ้ายังไม่มี snapshot ของโพสต์ลงวันที่นำเข้า จึงควรนำเข้าวันเดียวกับที่ดึง

ไฟล์ migration ใน `backend/supabase/migrations` ห้ามแก้หรือลบ เพราะ production ตรวจ checksum ของทุกไฟล์

A Next.js dashboard backed by Express and PostgreSQL (Supabase). The current UI follows `@jjayallday`. Profile and video measurements come from TikWM via RapidAPI.

## Local setup

Requires Node.js 22 and a PostgreSQL database.

```powershell
npm --prefix backend ci
npm --prefix frontend ci
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env.local
```

Only copy example files when the destination does not already exist. Set `DATABASE_URL`, `RAPIDAPI_KEY`, and `RAPIDAPI_HOST` in `backend/.env`. Secrets stay in ignored environment files.

The local backend uses `http://localhost:5001`, and the frontend uses `http://localhost:3000`. `NEXT_PUBLIC_API_URL` must include `/api`.

If port 3000 is occupied, Next.js can use 3001; both are allowed by the local CORS defaults. Start the backend and frontend in separate terminals. Local development uses `frontend/.env.local` with `http://localhost:5001/api`; `next build`/`next start` use the production API from `.env.production.local` instead. Use `npm run dev` when testing the local backend. The local example disables automatic sync so starting development does not consume upstream quota.

```powershell
npm --prefix backend run inspect
npm --prefix backend run migrate
npm --prefix backend run dev
```

In a second terminal:

```powershell
npm --prefix frontend run dev
```

To initialize or refresh a channel, call `POST /api/track/:username` with `Authorization: Bearer <SYNC_API_TOKEN>`. `POST /api/backfill/:username` uses the same credential and starts a bounded scan of older videos. Legacy GET routes require the same authorization header. These endpoints consume upstream API quota and write snapshots. They return HTTP 202 with `accepted: true` and `runId` after the running record and lease are committed; acceptance does not mean the sync succeeded. Read `GET /api/sync/:username` for progress and the final outcome.

## Database upgrades and recovery

`backend/schema.sql` is the reference for a fresh current database. The immutable original Supabase migration describes the legacy schema; `20261213000000_align_snapshot_schema.sql` upgrades it and initializes an empty database. `20261213010000_sync_tracking.sql` adds durable sync state and run history. Apply both before starting this version; startup and deployment preflight refuse to proceed when the sync tables are missing.

### 2026-12-21: schema `social` (ระยะ 1 ของ `docs/multiplatform-plan.md`)

`20261221000000_social_schema.sql` สร้าง schema `social` แล้วเรียก `social.import_legacy_tiktok()` เพื่อคัดลอกข้อมูล TikTok จากตารางเดิม ตารางเดิมไม่ถูกแก้ไข ฟังก์ชันนี้รันซ้ำได้ และจะเพิ่มเฉพาะแถวที่ยังไม่มี

- `video_stats` เก็บเฉพาะแถวล่าสุดของแต่ละวัน (เวลาไทย) ซึ่งเป็นแถวเดียวที่รายงานเคยใช้
- `tests/report-parity.test.ts` ยืนยันว่ารายงานทุก endpoint ที่ 1/2/7/30/90/190 วันจากข้อมูลที่ย้ายแล้ว ตรงกับผลจากโค้ดเดิม (`tests/fixtures/report-golden.json`)

### 2026-12-22: YouTube ย้ายเข้า `social` (ระยะ 2)

`20261222000000_youtube_in_social.sql` เพิ่ม `posts.last_seen_at`, `social.purge_expired()` และคัดลอกข้อมูล YouTube ที่ยังไม่หมดอายุจาก `analytics_v2` ด้วย `social.import_analytics_v2_youtube()` (รันซ้ำได้)

ลำดับ deploy ระยะ 2 (ต่อจากระยะ 1):

1. `npm --prefix backend run migrate`
2. ตั้ง `YOUTUBE_API_KEY` ใน env ของ backend (PM2) แล้ว deploy backend
3. ปิด cron ของ `youtube-production-daily.cjs` บนเซิร์ฟเวอร์ แล้วรัน `SELECT social.import_analytics_v2_youtube();` อีกครั้งเพื่อเก็บข้อมูลรอบสุดท้ายของสคริปต์
4. ตั้ง `YOUTUBE_HANDLE=jjayallday` ใน Vercel แล้วลบ `YOUTUBE_PRODUCTION_ENABLED`, `YOUTUBE_PRODUCTION_READER_URL`, `YOUTUBE_PRODUCTION_READER_CA` แล้ว deploy frontend
5. role `youtube_snapshot_production` และ view `youtube_data_preview` ยังอยู่ จะลบในระยะ 5

ลำดับ deploy ระยะ 1:

1. backup ฐานข้อมูล
2. `npm --prefix backend run migrate` (สร้าง `social` และคัดลอกข้อมูล)
3. deploy โค้ดใหม่ ถ้ายังไม่ได้ migrate โค้ดใหม่จะไม่ยอมเริ่มทำงาน
4. `npm --prefix backend run import:tiktok-legacy` เพื่อเก็บข้อมูลที่ process เดิมเขียนระหว่างข้อ 2 และ 3
5. เก็บตารางเดิมไว้อย่างน้อย 30 วัน ถ้าต้องย้อนกลับ ให้ deploy release ก่อนหน้า ซึ่งยังอ่านตารางเดิมได้ แต่ข้อมูลที่ sync หลังข้อ 3 จะอยู่ใน `social` เท่านั้น

`npm --prefix backend run migrate` applies the upgrade using a single transaction, an advisory lock and a checksum ledger (`app_schema_migrations`). A failed migration rolls back. It preserves legacy tables and counters, copies daily history without overwriting existing current rows, and records imported video counters at migration time. It never assigns those counters to the video's original posting date.

Before upgrading a deployed database:

1. Take a Supabase backup or use `pg_dump --format=custom` with the target database connection.
2. Restore that backup into a separate database and run the migration there.
3. Verify row counts, channel history and application reads, then migrate the intended deployment database.
4. Keep the backup and previous application revision. Recovery after a successful migration uses the backup; restoring it also removes writes made since that backup. Do not undo this upgrade by dropping tables or deleting snapshot history.

`inspect` reads schema and 7/30/90-day coverage without changing data or printing credentials. The changes in this repository do not automatically migrate the deployed database.

## Reporting rules

- Reporting dates, calendar grouping and posting recommendations use `Asia/Bangkok`.
- A period of N days means today and the preceding N−1 calendar days, rather than the oldest N stored rows.
- Headline metrics and video rankings are cumulative current measurements. Their labels distinguish them from changes over the selected reporting period.
- Growth compares the first and last observed dates within the selected period. Missing dates are not synthesized. The API returns observed dates and day counts.
- Views use the last available snapshot for each video as of each Thai reporting date. A date is unknown (`null`) unless the number of observed videos matches the channel's reported video count. Older counters can remain stale between rotation rounds; an end-of-list scan is not a simultaneous measurement of every clip.
- Unknown growth and zero baselines have a null percentage; one observation cannot establish growth. The UI does not substitute demo data.
- Best posting time comes from an observed day–hour pair and includes its sample size. It describes past averages, not a prediction or a causal guarantee.
- Existing historical channel dates are retained; old UTC-based daily records cannot be reliably reconstructed as Thai dates after daily overwrites.

## Checks

```powershell
npm --prefix backend test
npm --prefix backend run build
npm --prefix frontend run lint
npm --prefix frontend run build
```

Database tests use PGlite in memory and do not access Supabase or TikTok. They cover fresh and legacy migrations, replay safety, calendar ranges, missing snapshots, as-of totals, durable job status, overlap rejection, expired leases, atomic video writes, partial failure and cursor continuation. Frontend builds fetch the configured Google fonts.

## Deployment configuration

Set `NEXT_PUBLIC_API_URL` explicitly in the frontend build environment to the intended public backend URL ending in `/api`. Production builds fail if it is missing; the local development default is `http://localhost:5001/api`. The value is embedded during the build, so rebuild after changing it. `.env.local` is local-only and must not be uploaded as production configuration.

Confirmed production addresses are `https://tiktok-analytic-zeta.vercel.app` for the frontend and `https://tiktok-analytic.duckdns.org/api` for the backend. `frontend/.env.production.example` and `backend/.env.production.example` contain these public URL settings. The frontend hosting environment must set `NEXT_PUBLIC_API_URL=https://tiktok-analytic.duckdns.org/api`.

The deployment workflow targets DigitalOcean with PM2 and checks `http://127.0.0.1:5001/health`. `HOST=127.0.0.1` assumes a reverse proxy on that server. Container platforms usually require `HOST=0.0.0.0` and their assigned `PORT`.

Before pushing `main`, set GitHub repository variables `PRODUCTION_API_URL` (public HTTPS backend URL ending in `/api`) and `PRODUCTION_FRONTEND_ORIGIN` (public HTTPS frontend origin). Deployment reuses the same frontend/backend checks, with the actual production API URL passed into the frontend build. Both checks and production URL validation must pass before the SSH deployment starts. Production dependency audits reject high/critical findings.

On the server, merge the settings from `backend/.env.production.example` into the existing private `backend/.env`; preserve existing database/API credentials. Configure `PUBLIC_API_URL` to match the GitHub variable and include the production frontend origin in `ALLOWED_ORIGINS`. Set `SYNC_SCHEDULER_MODE` explicitly. Set `TRUST_PROXY_HOPS=1` only when the backend is bound to loopback behind one trusted reverse proxy; use 0 for a directly exposed backend. Do not trust arbitrary forwarded headers.

Generate distinct random administration/cron credentials using `npm --prefix backend run security:keys`. Values are written to the ignored `.local/production-security.env` and never printed. Copy `SYNC_API_TOKEN` into the private backend environment. `CRON_API_TOKEN` is required for external scheduling and must differ from the administration token. Do not put either token into a `NEXT_PUBLIC_*` variable, source control, URL or query string.

Run `npm --prefix backend run check:production` on the server before restart. It validates HTTPS URLs, required environment values, token lengths, explicit scheduler mode, rate limits, required tables and every migration checksum. Deployment also checks the server URLs against GitHub variables and aborts on a mismatch or a changed Git revision. PM2 restarts using `backend/ecosystem.config.cjs --update-env` so the private server environment is reloaded with `NODE_ENV=production`. This workflow deploys the backend; the frontend hosting provider must separately use the same production API URL and the passing checks.

## API access and image proxy

The dashboard remains readable without an administration token. Starting a manual update prompts for the administration credential; it stays in tab memory, can be cleared, and disappears after a page reload. The browser only sends it over HTTPS, except when both frontend and backend are local development endpoints. A missing/invalid token returns 401; an unconfigured token disables mutation routes with 503. Cron uses its separate token via an authorization header, never via a query parameter.

Rate limits are stored in PostgreSQL (`api_rate_limits`) so restarting the server or running several PM2 instances does not reset them. The defaults are 6 manual sync requests/hour, 2 backfill requests/hour and 4 external cron requests/hour per credential across client IPs, plus 30 authorization attempts/minute per IP. Status polling allows 120 requests/minute per IP; analytics reads allow 180/minute. A 429 response includes `Retry-After`; a failed rate-limit check fails closed with 503. Stored identities are hashed and expired counters are removed in bounded batches.

Image proxy requests must match a cover/avatar URL already stored by the application. Only HTTPS URLs under the configured CDN domain allowlist are accepted, with no userinfo or nonstandard ports. DNS answers must all be public unicast addresses, and the HTTPS connection is pinned to those validated answers. Every redirect is revalidated (at most three), environment proxies are disabled, requests share a 12-second deadline and decoded bodies are limited to 8 MiB. Only JPEG/PNG/WebP/GIF/AVIF content types are served, with `nosniff` and a restrictive CSP. SVG/HTML are rejected. TikTok signs image links for about two days. An expired link returns 404 with `no-store`; the proxy makes no other call, and the next sync that returns the clip or profile stores a new link (newest clips daily, the rest on the older-clip scan). The dashboard itself loads CDN links directly and shows a placeholder when one has expired. With `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set, the daily sync also copies each TikTok cover (240 px WebP, about 18 KB) and the avatar into the public Supabase Storage bucket `covers`; the API then returns those copies, which never expire, and falls back to the TikTok link for clips not copied yet. A link that has already expired is retried once sync stores a fresh one (newest clips daily, older clips through the rotating scan). The bucket is created automatically on first use. The proxy has per-IP and global limits.

## Automatic sync and progress

Choose exactly one `SYNC_SCHEDULER_MODE`:

- `internal` (default): the persistent backend schedules all tracked channels at `5 0 * * *` (00:05 Asia/Bangkok) and attempts catch-up after startup. External cron endpoints return 409 in this mode. A successful scheduled run is deduplicated per channel per Thai day, including across multiple backend processes. Failed/partial work can be retried.
- `external`: no internal schedule or startup catch-up is registered. Configure your external service to call `/api/cron/daily-sync/:username` with `Authorization: Bearer <CRON_API_TOKEN>`; the endpoint accepts bounded rotating work with HTTP 202, or returns 200 with `skipped: true` when the day's scheduled work already succeeded. The status endpoint reports the configured mode; it cannot verify that an external service is actually scheduled.
- `off`: automatic and external cron are disabled; manual sync and backfill remain available.

`SYNC_CRON_SCHEDULE` is interpreted in Asia/Bangkok. Scheduled work is daily-deduplicated even if the cron expression fires more frequently. The server must remain running for its internal schedule and background workers. A request timeout or browser navigation does not cancel an accepted job. A process crash interrupts the job; its lease expires after two minutes and a subsequent request can resume work. There is no separate persistent worker queue, and a failed daily job is retried at startup, the next scheduled tick or another explicit request, not in an unbounded automatic retry loop.

Every run fetches profile information and the newest page (up to 30 regular clips, plus any appended pinned clips). TikWM was observed returning 30 regular clips plus 3 pinned clips when `count=30`; the adapter accepts these additions while rejecting oversized regular pages and capping the total payload at 60 clips. Manual refresh stops there. Scheduled rotation fetches up to `SYNC_OLDER_PAGES_PER_RUN=2` additional pages; explicit backfill fetches up to `SYNC_BACKFILL_PAGES_PER_RUN=5` additional pages. The defaults budget at most 4 or 7 upstream requests respectively, including profile and newest-page requests. Requests are spaced by `SYNC_REQUEST_DELAY_MS=1500`; each upstream request has a 15-second timeout. Bounds are validated at startup.

The next older-page cursor is saved only after its entire page commits. An incomplete page is retried from its previous cursor. Duplicate pagination is rejected and the next run restarts the old-video scan from the newest page's continuation. Once the scan reaches the end, the next scheduled old-video sweep waits `SYNC_OLDER_REFRESH_HOURS=24`; newest clips continue to refresh. Explicit backfill can bypass this cooldown while retaining its page budget. Reaching the end means all available pages have been visited, not that TikTok supplied every private/deleted clip.

`channel_sync_state` uses a database lease; all profile, video, progress and cursor writes verify ownership inside a transaction. Video metadata, its snapshot and the progress increment commit together. An old worker cannot write after a replacement takes its expired lease. Stale running records appear as interrupted and are reconciled when the next worker acquires the channel.

`GET /api/sync/:username` returns the latest ten runs, start/finish times, committed video/page counts, attempted API requests, errors, running state, last successful completion and last completed scan. A failure after any committed profile/video data is `partial`; a failure before any data is saved is `failed`. Neither updates the last successful time. A successful bounded batch is not a promise of complete historical coverage.

The dashboard reads successful completion time from the backend, displays partial/failed work, and polls active jobs every three seconds (otherwise every thirty seconds). Completion refreshes the charts. Its success indicator is never based on the time the page was opened.

## Overview reporting

`GET /api/analytics/overview/:username?days=7|30|90` provides the Overview report (the API accepts integer periods from 1 to 365 days). Deploy the backend endpoint before releasing the frontend that consumes it. No schema migration is needed for this report.

The latest channel counters are separate from period performance. Reports end yesterday in Asia/Bangkok, so the current and previous periods contain equal numbers of completed calendar days. For an N-day period, the baseline is the recorded channel counter on the day before the period starts; the endpoint is the recorded counter on its final day. Missing boundary days produce null results, rather than a shorter implicit comparison. Percentage comparisons use period gains against prior-period gains and are undefined when the prior gain is zero or negative. ER differences use percentage points.

Period video gains require a same-date snapshot at the endpoint and a same-date baseline snapshot for every older video, with tracked video counts matching the channel's reported counts at both boundaries. Newly published clips start from zero; newly discovered older clips never start from zero. Missing counters and counter decreases produce null values for the affected metric. There is no historical carry-forward for period gains. Measurements are changes between observed snapshots, not exact midnight-to-midnight TikTok event totals. The follower chart defaults to cumulative recorded followers as a line, with an optional daily net-change bar chart. Cumulative points require an observation on that date; daily changes require observations on adjacent dates. Missing points remain gaps, negative daily changes appear below zero, and the cumulative axis is labeled as potentially not starting at zero. Both views follow the selected reporting period.

Publication-cohort rankings, median views, average views, weighted ER and shares per 1,000 views use the latest available statistics of tracked clips published within the selected dates. Those lifetime counters can include activity after the reporting window and older clips have had more time to accumulate views; the UI labels this distinction. Weighted ER is `(sum(likes) + sum(comments) + sum(shares)) / sum(views) * 100`. Missing-stat clips are excluded from that calculation and the measured sample count remains visible. Growth rankings can show individual measurable clips even when channel-wide coverage is incomplete. Neither rankings nor follower gains attribute new followers to a specific clip. Age-normalized 24-hour and 7-day video comparisons still require sufficiently timed historical snapshots and are not estimated.

Coverage includes both periods' observed channel days, baseline availability, tracked versus reported video counts, current measurement counts, and the oldest video update. A successful sync is not evidence that historical period coverage is complete. The report performs database reads only; requesting it does not sync TikTok or consume upstream API quota.
