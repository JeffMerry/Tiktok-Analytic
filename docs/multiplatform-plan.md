# แผนเก็บข้อมูล TikTok, YouTube, Instagram, Facebook ในโครงสร้างเดียว

สถานะ: **ร่างเพื่อรออนุมัติ** (21 ธันวาคม 2026) ยังไม่มีการแก้ฐานข้อมูลหรือโค้ด

## เป้าหมาย

- เก็บข้อมูลทั้ง 4 แพลตฟอร์มลงตารางชุดเดียวกัน โดยใช้ตัวดึงข้อมูล (collector) แยกตามแพลตฟอร์ม และใช้ระบบ sync ตัวเดียว
- รองรับบัญชี 2 แบบ:
  - **owned**: บัญชีของทีมเอง เชื่อมผ่าน OAuth ได้ จึงได้ข้อมูลเชิงลึก
  - **public**: บัญชีของคนอื่น ได้เฉพาะข้อมูลสาธารณะ
- ให้โครงสร้างง่ายกว่า `analytics_v2` จาก 20 ตารางเหลือ 7 ตาราง

## สิ่งที่มีอยู่ตอนนี้

| แพลตฟอร์ม | ที่เก็บข้อมูล | ตัวดึงข้อมูล |
|---|---|---|
| TikTok | ตาราง `public.channels`, `videos`, `channel_daily_stats`, `video_stats` | backend sync ในแอป (TikWM/RapidAPI) |
| YouTube | `analytics_v2.*` (20 ตาราง ส่วนใหญ่ไม่ได้ใช้) | สคริปต์ `backend/scripts/youtube-production-daily.cjs` ที่รันแยกบนเซิร์ฟเวอร์ |
| Instagram / Facebook | ไม่มี | ไม่มี |

ปัญหาหลัก:
- ข้อมูลอยู่สองโครงสร้าง และมีตัวดึงข้อมูลสองระบบ
- frontend ฝั่ง YouTube ต่อฐานข้อมูลตรงด้วย role พิเศษ แทนที่จะเรียก API
- `analytics_v2` มีกลไกที่ยังไม่ได้ใช้: workspace, policy version, metric status, budget และตาราง legacy mapping

## โครงสร้างใหม่ (schema `social`)

### ตาราง 7 ตัว

```
accounts ─┬─ posts ── post_snapshots      (สถิติคลิป วันละ 1 แถว)
          ├─ account_snapshots            (สถิติบัญชี วันละ 1 แถว)
          ├─ account_credentials          (token OAuth เฉพาะบัญชี owned)
          ├─ sync_state                   (lease + cursor)
          └─ sync_runs                    (ประวัติการ sync)
```

```sql
CREATE SCHEMA social;

CREATE TABLE social.accounts (
  id            BIGSERIAL PRIMARY KEY,
  platform      TEXT NOT NULL CHECK (platform IN ('tiktok','youtube','instagram','facebook')),
  platform_id   TEXT,                       -- ID ถาวรของแพลตฟอร์ม (YouTube UC..., IG user id, FB page id)
  handle        TEXT NOT NULL,              -- ชื่อ @ หรือ page username ปัจจุบัน
  access        TEXT NOT NULL CHECK (access IN ('public','owned')),
  display_name  TEXT,
  avatar_url    TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT true,   -- ปิดการ sync โดยไม่ต้องลบข้อมูล
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, handle),
  UNIQUE (platform, platform_id)
);

CREATE TABLE social.posts (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES social.accounts(id),
  platform_post_id TEXT NOT NULL,
  format        TEXT NOT NULL DEFAULT 'unknown', -- video, short, reel, post, carousel, story, live ...
  caption       TEXT,
  url           TEXT,
  thumbnail_url TEXT,
  duration_sec  INTEGER,
  published_at  TIMESTAMPTZ,
  last_seen_at  TIMESTAMPTZ,
  UNIQUE (account_id, platform_post_id)
);

-- ค่า NULL = แพลตฟอร์มไม่ส่งค่ามา หรือไม่รองรับ (ไม่ใช่ 0)
CREATE TABLE social.account_snapshots (
  account_id    BIGINT NOT NULL REFERENCES social.accounts(id),
  date          DATE NOT NULL,              -- วันตามเวลาไทย
  fetched_at    TIMESTAMPTZ NOT NULL,
  followers     BIGINT,                     -- followers / subscribers / page follows
  likes         BIGINT,
  views         BIGINT,
  posts_count   BIGINT,
  extra         JSONB NOT NULL DEFAULT '{}',-- metric เฉพาะแพลตฟอร์ม เช่น reach, profile_views
  PRIMARY KEY (account_id, date)
);

CREATE TABLE social.post_snapshots (
  post_id       BIGINT NOT NULL REFERENCES social.posts(id) ON DELETE CASCADE,
  date          DATE NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL,
  views         BIGINT,
  likes         BIGINT,
  comments      BIGINT,
  shares        BIGINT,
  saves         BIGINT,
  extra         JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (post_id, date)
);

CREATE TABLE social.account_credentials (
  account_id    BIGINT PRIMARY KEY REFERENCES social.accounts(id),
  provider      TEXT NOT NULL,              -- instagram_login, facebook_login
  token_cipher  TEXT NOT NULL,              -- เข้ารหัสด้วยคีย์ใน env ห้ามเก็บ token แบบข้อความธรรมดา
  scopes        TEXT[] NOT NULL,
  expires_at    TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE social.sync_state (
  account_id        BIGINT PRIMARY KEY REFERENCES social.accounts(id),
  active_run_id     UUID,
  lease_expires_at  TIMESTAMPTZ,
  cursor            TEXT,
  cursor_due_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at   TIMESTAMPTZ,
  last_daily_date   DATE
);

CREATE TABLE social.sync_runs (
  id            UUID PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES social.accounts(id),
  source        TEXT NOT NULL,              -- manual, scheduler, cron, backfill
  mode          TEXT NOT NULL,              -- latest, rotating, backfill
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','partial','failed')),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ,
  api_requests  INTEGER NOT NULL DEFAULT 0,
  posts_saved   INTEGER NOT NULL DEFAULT 0,
  error_code    TEXT,
  error_message TEXT
);
CREATE INDEX ON social.sync_runs (account_id, started_at DESC);
```

### การตัดสินใจที่ทำให้โครงสร้างง่ายขึ้น

| ใน `analytics_v2` | ในโครงสร้างใหม่ | เหตุผล |
|---|---|---|
| workspaces, members, creators | ตัดออก | ใช้ทีมเดียว ถ้ามีหลายทีมค่อยเพิ่มคอลัมน์ทีหลัง |
| `source_policy_versions` | ตัดออก ย้าย retention ไปเป็นค่า config ในโค้ดแยกตามแพลตฟอร์ม | ไม่ต้องอ้างถึง policy ในทุกแถว |
| `metric_status` + `metric_definitions` | ใช้ `NULL` แทน | NULL ก็บอกได้แล้วว่าไม่ทราบค่า ไม่ต้องตรวจสถานะของทุก metric |
| snapshot หลายแถวต่อวัน | **1 แถวต่อวัน** (upsert ทับด้วยค่าล่าสุดของวัน) | รายงานเดิมใช้ "ค่าล่าสุดของแต่ละวัน" อยู่แล้ว และ query ง่ายขึ้นมาก |
| metric ตายตัว 5 ตัว | ใช้คอลัมน์หลักร่วมกัน + `extra JSONB` | Meta เปลี่ยนชื่อ metric บ่อย เช่น `impressions` ถูกแทนด้วย `views` จึงไม่ต้องเขียน migration ทุกครั้ง |
| budget, reservations, import, writer ownership | ตัดออก | rate limit ใช้ `api_rate_limits` เดิม และ quota ใช้ตัวนับใน `sync_runs` |
| `content_groups` (จับคู่คลิปข้ามแพลตฟอร์ม) | เลื่อนไปทำทีหลัง | ยังไม่มี UI ถ้าต้องการค่อยเพิ่ม `content_key` ใน `posts` |

## ระบบ sync

ใช้ `SyncService` ตัวเดิม (lease, cursor, partial/failed) แต่เปลี่ยนจากการผูกกับ TikTok ไปทำงานกับ `account_id` และ collector ของแต่ละแพลตฟอร์ม:

```ts
interface Collector {
  fetchAccount(account): Promise<AccountData>;                 // → account_snapshots
  listPosts(account, cursor): Promise<{ posts: PostData[]; nextCursor: string | null }>;  // → posts + post_snapshots
}
// collectors/tiktok.ts, youtube.ts, instagram.ts, facebook.ts
```

- scheduler รันวันละครั้ง ไล่ sync ทุกบัญชีที่ `is_active` ในกระบวนการเดียว
- **YouTube ไม่ต้องใช้สคริปต์แยกอีกต่อไป**
- frontend ทุกแพลตฟอร์มเรียกผ่าน API เดียวกัน `/api/analytics/:platform/:handle/...`
  - เลิกใช้ `YOUTUBE_PRODUCTION_READER_URL` / `_CA` และ view `youtube_data_preview`

### ข้อจำกัดของแต่ละแพลตฟอร์ม

| แพลตฟอร์ม | public (บัญชีคนอื่น) | owned (บัญชีทีม) | ข้อควรระวัง |
|---|---|---|---|
| TikTok | TikWM/RapidAPI (ของเดิม) | — | เงื่อนไขของ provider ยังไม่ชัด ดู [rapidapi-policy-review.md](rapidapi-policy-review.md) |
| YouTube | Data API ด้วย API key (ของเดิม) | (ทำทีหลังได้ผ่าน YouTube Analytics API) | **ตามนโยบายของ YouTube API ห้ามเก็บข้อมูลที่ไม่ได้รับอนุญาตเกิน 30 วัน** สคริปต์เดิมจึงตั้ง retention ไว้ 29 วัน งานลบข้อมูลรายวันต้องมีต่อ |
| Instagram | Business Discovery: อ่านได้เฉพาะบัญชี Business/Creator ต้องใช้ Facebook Login และมีบัญชี IG ของทีมที่ผูกกับ Facebook Page | Instagram API with Instagram Login: ได้ insights ของโพสต์และบัญชี (scope `instagram_business_manage_insights`) | metric `impressions` ถูกยกเลิกแล้ว ใช้ `views` แทน |
| Facebook | ต้องได้ฟีเจอร์ **Page Public Content Access** ผ่าน App Review + Business Verification | Page access token (`pages_read_engagement`) | metric ของ Page Insights ทยอยถูกยกเลิกตั้งแต่ปี 2025–2026 จึงเก็บใน `extra` |

ทั้ง IG และ FB ต้องมี **Meta App** ของทีม รวมถึง Business Verification และ App Review สำหรับ permission ที่ใช้กับบัญชีคนอื่น ขั้นตอนนี้อาจใช้เวลาหลายสัปดาห์ จึงควรยื่นตั้งแต่ระยะที่ 1

## ระยะการทำงาน

**ระยะ 0: เตรียม**
1. commit/merge branch `simplify/production-only`
2. สร้าง Meta App และยื่น Business Verification ทันที เพื่อรอผลไปพร้อมกับงานระยะ 1–2

**ระยะ 1: โครงสร้างใหม่ + ย้าย TikTok** (งานใหญ่และเสี่ยงที่สุด)

> สถานะ 2026-12-21: ข้อ 1–4 เขียนโค้ดเสร็จแล้ว ข้อ 5 ผ่านบน fixture ใน `tests/report-parity.test.ts` แต่ยังไม่ได้ลองกับ backup จริงของ production ข้อ 6 ยังไม่ได้ทำ
> - ย้ายข้อมูลด้วยฟังก์ชัน `social.import_legacy_tiktok()` ซึ่ง migration เรียกเอง และรันซ้ำได้ด้วย `npm run import:tiktok-legacy`
> - เพิ่มคอลัมน์ที่ต้องใช้ให้ผลเท่าเดิม: `accounts.is_verified`, `posts.first_seen_at`, `sync_state.last_full_scan_at` และตัวนับใน `sync_runs`
> - เพิ่มลำดับรองด้วย `id` ในรายการคลิป เพื่อไม่ให้คลิปที่ค่าเท่ากันสลับหรือซ้ำกันระหว่างหน้า
1. migration สร้าง schema `social` เป็นการเพิ่มอย่างเดียว ไม่แตะตารางเดิม
2. แปลง `SyncService`/`SyncStore` ให้ใช้ `account_id` + collector แล้วย้าย `tiktokApi.ts` ไปเป็น `collectors/tiktok.ts`
3. สคริปต์ย้ายข้อมูลครั้งเดียว:
   - `channels` → `accounts`
   - `channel_daily_stats` → `account_snapshots`
   - `videos` → `posts`
   - `video_stats` → `post_snapshots` (เลือกแถวล่าสุดของแต่ละวันตามเวลาไทย)
4. เขียน query ของรายงานใน `routes/analytics.ts`, `overviewModel.ts`, `growth.ts` (ประมาณ 30 query) ให้อ่านจากตารางใหม่
5. **ตรวจความถูกต้อง:** restore backup ของ production ลงฐานข้อมูลบนเครื่อง ย้ายข้อมูล แล้วเทียบตัวเลขรายงาน 7/30/90 วันระหว่างโค้ดเก่ากับโค้ดใหม่ ต้องตรงกันทุกค่า
6. deploy: backup → migrate → ย้ายข้อมูล → สลับโค้ด เก็บตารางเดิมไว้แบบอ่านอย่างเดียวอย่างน้อย 30 วัน

**ระยะ 2: ย้าย YouTube เข้า engine**

> สถานะ 2026-12-22: ข้อ 1–4 เขียนโค้ดเสร็จแล้ว และผ่านเทสต์ด้วย YouTube API จำลอง ยังไม่ได้ลองกับ API จริงและยังไม่ได้ deploy
> - `collectors/youtube.ts` ใช้ API key จาก `YOUTUBE_API_KEY` อ่านคลิปทุกคลิปในรอบเดียวทุกวัน
> - API กลาง `/api/social/:platform/:handle` ใช้กับ Instagram/Facebook ได้ต่อ
> - frontend ไม่ต่อฐานข้อมูลตรงแล้ว และถอด `pg` ออกจาก frontend
1. `collectors/youtube.ts` ดัดแปลงจาก `youtube-production-daily.cjs` โดยเก็บ API key ใน env ของ backend
2. ย้ายข้อมูล YouTube ที่ยังไม่หมดอายุจาก `analytics_v2`
3. ให้ frontend แท็บ YouTube อ่านจาก API
4. ปิดสคริปต์แยกบนเซิร์ฟเวอร์ และตั้งงานลบข้อมูล YouTube ที่อายุเกิน 29 วัน

**ระยะ 3: Instagram**
1. หน้าเชื่อมบัญชี owned ด้วย OAuth (Instagram Login) เก็บ token แบบเข้ารหัส และต่ออายุ long-lived token ก่อนหมดอายุ
2. `collectors/instagram.ts` สำหรับ owned (insights) และ public (Business Discovery)
3. หน้าแดชบอร์ด Instagram ใช้ component เดียวกับ TikTok

**ระยะ 4: Facebook**
1. เริ่มจาก Page ของทีม (owned) ก่อน
2. Page สาธารณะของคนอื่นจะเปิดได้หลังจาก Meta อนุมัติ Page Public Content Access

**ระยะ 5: เก็บกวาด**
1. หลังทุกอย่างเสถียรไม่น้อยกว่า 30 วัน ให้ backup แล้วใช้ migration ใหม่ `DROP` ตาราง legacy และ schema `analytics_v2`
2. ลบ role `youtube_snapshot_production` และ view `youtube_data_preview`

## เรื่องที่ต้องตัดสินใจก่อนเริ่ม

- [ ] อนุมัติ schema 7 ตารางข้างบน (โดยเฉพาะการเก็บ snapshot วันละ 1 แถว)
- [ ] ใครเป็นผู้ดูแล Meta App / Business Manager ของทีม
- [ ] รายชื่อบัญชี IG/FB ทั้งแบบ owned และ public ที่จะเก็บในรอบแรก
- [ ] ระยะเวลาเก็บข้อมูล (retention) ของแต่ละแพลตฟอร์ม ยกเว้น YouTube ที่บังคับไว้ 29 วัน

## แหล่งอ้างอิง

ข้อมูล Meta API มาจากการค้นเว็บวันที่ 21 ธันวาคม 2026 ส่วนใหญ่เป็นบทความจากบุคคลที่สาม ต้องตรวจกับเอกสารทางการของ Meta อีกครั้งก่อนเริ่มระยะ 3–4

- [Instagram API with Instagram Login (Meta)](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login.md)
- [Instagram Platform insights (Meta)](https://developers.facebook.com/documentation/instagram-platform/insights)
- [Page Feed reference (Meta)](https://developers.secure.facebook.com/docs/graph-api/reference/page/feed/)
- [Page Insights API Updates, 15 Aug 2025 (Meta)](https://developers.facebook.com/blog/post/2025/08/15/page-insights-api-updates/)
- [Instagram Data API in 2026 (Storiesfly)](https://storiesfly.com/blog/instagram-data-api-2026)
- [Facebook Social Data API in 2026 (Datashake)](https://www.datashake.com/blog/facebook-social-data-api-in-2026)
