# YouTube Public Data Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** เพิ่มหนึ่งช่อง YouTube ลงฐานกลางหลังการย้าย TikTok บน staging ผ่าน โดยเก็บและแสดงข้อมูลสาธารณะตามสิทธิ์ของ API project

**Architecture:** ต่อ YouTube adapter เข้าสัญญาข้อมูลกลาง ใช้ policy checks ที่ backend ก่อนเก็บและก่อนคืนข้อมูล ทุก observation มีอายุของตัวเอง และใช้ reader แยกจากสูตร TikTok

**Tech Stack:** Backend TypeScript/pg เดิม, YouTube Data API v3 ผ่าน axios เดิม, node:test และ PostgreSQL/PGlite

**Spec:** `docs/superpowers/specs/2026-12-15-multiplatform-data-design.md`

## Global Constraints

- เริ่มงานหลัง Task 6 ของ `2026-12-15-tiktok-foundation-migration.md` มี report staging ผ่าน
- ไม่ให้เจ้าของช่องล็อกอิน ใช้ API Key ของผู้พัฒนาที่ฝั่ง backend เท่านั้น
- เริ่มเก็บ public uploads ทุกประเภท การจัดประเภท Shorts ใช้ unknown เมื่อไม่มีหลักฐาน
- ยึด policy/access version จาก spec ปิด derived operations ที่ยังไม่ได้รับสิทธิ์ และไม่ต่ออายุ snapshot เก่าด้วยการ fetch ค่าปัจจุบัน
- API Key, raw body และ URL ที่มี key ไม่อยู่ใน log/error/report หรือ frontend

## Task 1 — Policy lifecycle ก่อน ingest

**Files:** สร้าง `backend/src/multiplatform/sourcePolicy.ts`, `backend/src/multiplatform/retention.ts`, `backend/tests/multiplatform-policy.test.ts`, `backend/tests/multiplatform-retention.test.ts`

**Interfaces:** `assertOperation(policyVersionId, operation, now)` และ `purgeExpired(query, now): Promise<{observationsDeleted:number; metadataExpired:number}>`

- [ ] ทบทวน YouTube Developer Policies III.E.4/III.L และสิทธิ์จริงของ API project แล้วสร้าง immutable policy version ที่มี reference และ reviewed_at
- [ ] เขียน test ว่า derived ER/growth/combined score ถูกปฏิเสธสำหรับ public_api_key แม้เรียก backend ตรง
- [ ] กำหนด expires_at ของสถิติ public ไม่เกิน fetched_at + 30 วัน ทดสอบด้วย clock injection ไม่รอเวลาจริง
- [ ] Reader กรองหมดอายุทันที และ worker ลบ observations/cache/metadata ที่ไม่ได้ refresh รวมถึงความสัมพันธ์ที่อ้างข้อมูลซึ่งถูกลบ
- [ ] ทดสอบว่า metadata refresh ต่ออายุเฉพาะค่าที่เพิ่งตรวจใหม่ ไม่ยืดอายุ observation เก่า และ content notes ที่ทีมเขียนเองไม่ถูกลบหรือใช้เก็บสำเนา API data แทน
- [ ] Run `npx tsx --test tests/multiplatform-policy.test.ts tests/multiplatform-retention.test.ts` ใน backend แล้ว commit `feat(policy): enforce YouTube data lifecycle`

## Task 2 — YouTube provider และงบ request

**Files:** สร้าง `backend/src/multiplatform/youtubeProvider.ts`, `backend/src/multiplatform/youtubeConfig.ts`, `backend/tests/youtube-provider.test.ts` แก้ `backend/.env.example`

**Interfaces:** `resolveChannel(locator)`, `listUploads(playlistId,cursor)`, `getVideos(ids)` คืน normalized metadata/metrics/page โดยใช้ decimal strings และ MetricStatus จาก foundation

- [ ] เขียน fixtures สำหรับช่องที่ซ่อน subscribers, subscribers ปัดเศษ, video ไม่คืน likes/comments, ID ไม่อยู่ในผลตอบ, quota exhausted และ 5xx
- [ ] ใช้ channels.list หา Channel ID/uploads playlist, playlistItems.list ไล่รายการ และ videos.list แบบแบ่งไม่เกิน 50 IDs ตรวจเอกสาร cost/current quota ก่อนกำหนดงบ ไม่ใช้ search เป็นทางหลักของการไล่ทั้งช่อง
- [ ] map audience_kind=subscribers, status=rounded เมื่อเป็น public count และ NULL/hidden เมื่อซ่อน shares/saves ที่ไม่มีให้ใช้ NULL/unsupported
- [ ] แยก request count กับ quota units เก็บ backoff/Retry-After เมื่อมี retryable response และหยุด run เมื่อ quota ไม่พอ ไม่สร้างรอบยิงซ้ำไม่สิ้นสุด
- [ ] Config ใช้ `YOUTUBE_API_KEY`, `YOUTUBE_CHANNEL_ID`, `YOUTUBE_SYNC_ENABLED=false`, `YOUTUBE_MAX_REQUESTS_PER_RUN` และ `YOUTUBE_MAX_QUOTA_UNITS_PER_RUN` ตั้งต้นงบเล็กใน staging จาก endpoint costs ที่ตรวจแล้ว
- [ ] Sanitize axios errors ก่อนส่งเข้า ingestion run โดยลบ query key และ Authorization ทั้งหมด
- [ ] Run provider tests/build แล้ว commit `feat(youtube): add public data provider`

## Task 3 — Ingest บน staging หนึ่งช่อง

**Files:** สร้าง `backend/src/multiplatform/youtubeSync.ts`, `backend/tests/youtube-sync.test.ts` แก้ cli.ts

- [ ] ใช้ public_api_key policy จาก Task 1 และ lease/cursor contract ของ foundation เก็บเฉพาะรายการที่ API ส่งกลับจริง
- [ ] เขียน test crash/retry/duplicate IDs, deleted-or-inaccessible result, unavailable metadata และ observation expiry
- [ ] เพิ่ม `stage-youtube-sync --max-pages 1` ที่ผ่าน staging guard และต้องเปิด config อย่างชัดเจน คำสั่งนี้ใช้โควตา Google จริง
- [ ] ทดลองหนึ่งช่องหนึ่งหน้า บันทึก counts/request/quota/expiry แบบไม่มี key แล้วรันซ้ำตรวจ idempotency และ freshness
- [ ] Commit `feat(youtube): ingest public uploads into staging`

## Task 4 — Reader v2 และการตรวจสิทธิ์

**Files:** สร้าง `backend/src/multiplatform/readAccounts.ts`, `backend/src/multiplatform/readPublications.ts`, `backend/src/routes/analyticsV2.ts`, `backend/tests/analytics-v2.test.ts` แก้ app.ts

- [ ] Endpoint เริ่ม `GET /api/v2/analytics/accounts` และ `GET /api/v2/analytics/accounts/:accountId/publications` ผ่าน requireWorkspaceContext ของ workspaceContext.ts จาก Task 8 ของ foundation จึงต้องทำ task นี้ก่อนเปิด route
- [ ] ส่งเฉพาะ counters ต้นทางที่ยังไม่หมดอายุ พร้อม metric status, source, observed_at และ expires_at ใช้ string เมื่อเกิน safe integer
- [ ] จำกัด pagination/cursor และ sort จากค่าที่อนุญาต ไม่ส่ง JSONB provenance ที่มีข้อมูลภายในทั้งชุด
- [ ] ทดสอบ cross-workspace 403/404, expired records ไม่ถูกคืน และ query ที่ขอ derived metric ถูกปฏิเสธ
- [ ] ทดสอบ source ว่าค่าคืนไม่รวม TikTok/YouTube เป็น unique audience และไม่ reuse buildOverview ของ TikTok กับ YouTube
- [ ] Run route tests/backend suite/build แล้ว commit `feat(api): expose scoped public platform data`

## Task 5 — จับคู่คลิปและเตรียม UI แบบรักษาของเดิม

**Files:** สร้าง `backend/src/multiplatform/contentGroups.ts`, `backend/tests/content-groups.test.ts` และเพิ่ม routes ใน analyticsV2.ts

- [ ] Implement create group, attach publication, detach publication ด้วย transaction และ role ที่มีสิทธิ์แก้
- [ ] เขียน test ข้าม workspace/creator ต้องล้มเหลว, attach ซ้ำไม่เพิ่มรายการ และหนึ่ง group มีหลาย publication ใน platform เดียวกันได้
- [ ] เริ่ม endpoint read เปรียบเทียบค่าต้นทางข้างกันพร้อมป้าย platform/time/precision ห้ามสรุป winner ด้วย metric ใหม่ที่ยังไม่อนุญาต
- [ ] ทดสอบถอด API metadata ที่หมดอายุแล้วไม่เหลือ dangling relationship หรือข้อมูลต้นทางที่คัดลอกไว้ใน notes
- [ ] Commit `feat(content): add manual cross-platform content groups`

การออกแบบหน้าจอเป็นงานถัดจาก backend นี้ ใช้ธีมมืด Anuphan/Manrope เดิม ไม่เปลี่ยนหน้าจอ TikTok จน API v2 และผล staging ผ่าน

## Task 6 — ซ้อม retention, backup/restore และ readiness

**Files:** เพิ่ม `docs/runbooks/youtube-staging.md` และ `backend/tests/youtube-lifecycle.test.ts` แก้ runbook backup จาก foundation

- [ ] ใช้ injected clock สร้างข้อมูลอายุ 29/30/31 วัน ตรวจ query filtering, refresh, purge และ restore purge ก่อนเปิด reader
- [ ] ตรวจ backup ทั้ง public/analytics_v2 และสำเนา cache/export ให้มี lifecycle ที่ไม่สร้าง archive API data ถาวร โดยใช้ข้อกำหนดปัจจุบันและสิทธิ์ project จริง
- [ ] ซ้อม quota failure, key missing/revoked และ disabled scheduler ให้ TikTok writer ทำงานต่อได้
- [ ] Run backend suite/build และ frontend checks เมื่อเริ่มต่อ UI เก็บผลใน `.local/staging-postgres/youtube-readiness-report.json`
- [ ] Commit `test(youtube): verify retention and staging readiness`

## เกณฑ์จบ

TikTok staging ผ่านก่อนเริ่ม provider ใหม่ YouTube หนึ่งช่องดึงรายการและแสดง counter ต้นทางได้ มีผลทดสอบ expiry และ authorization isolation ไม่มี key รั่ว ไม่มี derived report ที่ไม่ได้สิทธิ์ และข้อมูลเดิมยังใช้งานได้ การ deploy production และการเปิดผู้ใช้หลายทีมเป็นขั้น rollout ถัดไป

## Self-review

ครอบคลุม API source, NULL/rounded data, retention, policy operations, shared tenancy, quota, cursor, matching และ backup ตาม spec ไม่มีข้อกำหนดให้เพิ่ม OAuth ในรอบนี้ และยังไม่รับปาก historical YouTube 90 วัน
