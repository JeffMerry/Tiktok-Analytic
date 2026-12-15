# แบบร่างฐานข้อมูลกลางสำหรับ TikTok และ YouTube

สถานะ Approved design ผู้ใช้อนุมัติโครงสร้างวันที่ 15 ธันวาคม 2026 โดยให้ย้าย TikTok และตรวจบน staging ก่อนเพิ่ม YouTube ยังไม่มี migration หรือการแก้ฐานข้อมูลจริง

## เป้าหมายและขอบเขต

เริ่มใช้ภายในทีมเจออเดย์ เก็บข้อมูล TikTok ผ่าน RapidAPI เดิม และข้อมูลสาธารณะ YouTube ผ่าน YouTube Data API ด้วย API Key ของผู้พัฒนา เผื่อหลายทีมและหลายช่องในอนาคต แต่ยังไม่เพิ่มระบบชำระเงินหรือเปิดสมัคร SaaS ในรอบนี้

เงื่อนไขเดิมคือไม่ต้องให้เจ้าของช่องล็อกอิน แผนนี้จึงไม่พึ่ง OAuth และไม่รับปากข้อมูล watch time, retention, รายได้ หรือข้อมูลผู้ชมหลังบ้าน ขอบเขตที่เสนอสำหรับ YouTube คือรายการอัปโหลดสาธารณะทั้งหมดก่อน การแยก Shorts/คลิปยาวต้องมีหลักฐานหรือการจัดหมวดโดยทีม ห้ามตัดสินจากความยาวอย่างเดียว

ผลลัพธ์รุ่นแรกคือดูช่องและรายการคลิปแยกแพลตฟอร์ม ดูค่าที่ API ส่งมาพร้อมแหล่งที่มาและเวลาที่เก็บ และให้ทีมจับคู่คลิปเองได้ ยังไม่รวมคะแนนรวมข้ามแพลตฟอร์มหรือ AI Insights

## ทางเลือกและข้อเสนอ

| แนวทาง | ข้อดี | ผลกระทบ |
|---|---|---|
| เพิ่ม platform ลงตารางเดิมทันที | ตารางน้อย | ต้องเปลี่ยน uniqueness, คีย์ sync และสูตรรายงานที่ผูก TikTok พร้อมกัน |
| เพิ่มตารางกลางแล้วทยอยย้าย — แนะนำ | ตรวจความตรงกันและย้อนกลับได้เป็นช่วง | มีตารางเดิมกับตารางใหม่ร่วมกันระหว่างย้าย ต้องกำหนดเจ้าของการเขียนให้ชัด |
| แยกฐานข้อมูลตามแพลตฟอร์ม | แยกระบบรวบรวมได้ชัด | จับคู่คลิป บังคับสิทธิ์ทีม และทำรายงานร่วมยากขึ้น |

ใช้ PostgreSQL เดิม เพิ่ม schema `analytics_v2` สำหรับตารางรุ่นใหม่ และคงตารางใน `public` ระหว่างย้าย ชื่อนี้เป็นข้อเสนอในการออกแบบ

## ข้อค้นพบจากระบบเดิม

- `channels.username` unique ทั้งระบบ และ `videos.video_id` unique ทั้งระบบ ยังไม่มี platform หรือขอบเขตทีม
- `channel_sync_state` และ `sync_runs` อ้าง username การเปลี่ยนชื่อหรือเพิ่มแพลตฟอร์มต้องแยกจากตัวตนภายใน
- `channel_daily_stats` เก็บได้หนึ่งค่าต่อช่องต่อวัน ส่วน `video_stats` เก็บตามเวลาที่ดึง
- ตัวนับเดิมหลายช่องเป็น INT และบางช่อง default 0 ซึ่งไม่เหมาะกับข้อมูลที่แพลตฟอร์มไม่ส่งมา
- `overview.ts` คำนวณผลต่างและ ER จาก snapshot สำหรับ TikTok สูตรนี้ต้องไม่ถูกนำไปใช้กับ YouTube โดยอัตโนมัติ
- ระบบเดิมมี lease, cursor, retry และสถานะ partial แล้ว ควรรักษาพฤติกรรมเหล่านี้ขณะย้าย

## โครงสร้างเชิงตรรกะ

```mermaid
erDiagram
    workspaces ||--o{ workspace_members : authorizes
    workspaces ||--o{ creators : contains
    creators ||--o{ platform_accounts : owns
    platform_accounts ||--o{ publications : publishes
    platform_accounts ||--o{ account_observations : records
    platform_accounts ||--o{ ingestion_runs : synchronizes
    platform_accounts ||--o{ account_sync_state : checkpoints
    publications ||--o{ publication_observations : records
    creators ||--o{ content_groups : groups
    content_groups ||--o{ content_group_items : includes
    publications ||--o| content_group_items : matches
    ingestion_runs ||--o{ account_observations : provides
    ingestion_runs ||--o{ publication_observations : provides
```

ทุกตารางที่เป็นข้อมูลทีมมี `workspace_id UUID NOT NULL` ตารางหลักใช้ UUID เป็นคีย์ภายใน ใช้ `TIMESTAMPTZ` สำหรับเวลา UTC และใช้ timezone ของ workspace เมื่อตัดวันรายงาน ค่าเริ่มต้นคือ `Asia/Bangkok`

### ขอบเขตทีมและตัวตน

| ตาราง | ฟิลด์หลักและข้อกำหนด |
|---|---|
| workspaces | `id`, `name`, `timezone`, `created_at` เริ่มหนึ่ง workspace |
| workspace_members | `workspace_id`, `auth_issuer`, `auth_subject`, `role` unique สามฟิลด์แรก ตรวจ issuer/subject จาก token ที่ backend ตรวจสอบแล้ว รองรับผู้ให้บริการยืนยันตัวตนโดยไม่บังคับ subject เป็น UUID |
| creators | `id`, `workspace_id`, `display_name` รวมบัญชีหลายแพลตฟอร์มของ creator เดียว |
| platform_accounts | `id`, `workspace_id`, `creator_id`, `platform`, `external_account_id`, `current_handle`, `identity_status`, `lookup_locator`, `created_at` |

`platform` เริ่มจาก `tiktok` และ `youtube` บังคับค่าด้วย CHECK ที่ขยายผ่าน migration ได้

บัญชี YouTube ใช้ Channel ID ที่ได้จาก API เป็น external ID และเก็บ handle เป็นข้อมูลแสดงผล TikTok ใช้ ID ถาวรเมื่อ provider ส่งมาและตรวจยืนยันได้ บัญชีเก่าที่มีเพียง username ให้ `external_account_id` เป็น NULL และ `identity_status=handle_only` ห้ามสร้าง ID ถาวรจาก handle โดยอ้างว่าเป็น ID ของแพลตฟอร์ม

ตั้ง partial unique `(workspace_id, platform, external_account_id)` เมื่อ ID ไม่เป็น NULL และตั้ง partial unique handle ปัจจุบันภายใน workspace/platform เพื่อไม่เพิ่มบัญชีซ้ำก่อนยืนยันตัวตน คีย์ sync และ FK ใช้ UUID ภายในเสมอ เมื่อ handle เปลี่ยน การจับบัญชีเดิมต้องอาศัย ID ที่ยืนยันแล้วหรือการยืนยันของผู้ดูแล

`lookup_locator` เก็บ URL/ตัวระบุที่ทีมกรอกเพื่อค้นหาบัญชี แยกจาก cache metadata ของ API และติดป้ายที่มาอย่างชัดเจน ไม่ใช้ฟิลด์นี้หลีกเลี่ยงการลบ API Data ที่หมดอายุ

### คลิปและการจับคู่คอนเทนต์

| ตาราง | ฟิลด์หลักและข้อกำหนด |
|---|---|
| publications | `id`, `workspace_id`, `account_id`, `platform`, `external_publication_id`, `title`, `description`, `published_at`, `duration_ms`, `thumbnail_url`, `canonical_url`, `content_format`, `format_source`, `availability`, `last_seen_at`, `metadata_fetched_at`, `metadata_expires_at` |
| content_groups | `id`, `workspace_id`, `creator_id`, `name`, `notes`, `created_at` เป็นชื่อและบันทึกที่ทีมเขียนเอง |
| content_group_items | `workspace_id`, `content_group_id`, `publication_id`, `matched_by`, `matched_at` unique `publication_id` ภายในทีม |

`publications` unique `(workspace_id, platform, external_publication_id)` ตรวจ platform ให้ตรงกับบัญชีผ่าน composite FK บัญชีต้องมี unique `(workspace_id, id, platform)` รองรับการอ้างอิงดังกล่าว

content group หนึ่งมีคลิปหลายรายการในแพลตฟอร์มเดียวกันได้ เช่น ฉบับเต็ม คลิปตัด และอัปโหลดใหม่ แต่ publication หนึ่งอยู่ได้หนึ่งกลุ่มในรุ่นแรก แยกการเผยแพร่แต่ละครั้งตาม external ID

การจับคู่เริ่มจากทีมเลือกเอง มีการถอดคู่และแก้ไขได้ ไม่รวมคลิปอัตโนมัติเพียงเพราะชื่อคล้ายกัน ทุกความสัมพันธ์ต้องอยู่ workspace และ creator เดียวกัน ต้องตรวจทั้งใน transaction และข้อบังคับฐานข้อมูลที่เหมาะสม

`availability` มี `available`, `unavailable`, `unknown` การไม่พบ ID หนึ่งครั้งอาจเกิดจากสิทธิ์หรือการตอบไม่ครบ จึงห้ามสรุปว่า deleted ทันที เมื่อไม่พบให้บันทึกผลการตรวจและตรวจซ้ำตามนโยบายต้นทาง

metadata ที่ได้จาก API ต้องมี provider, policy version และ provenance เช่นเดียวกับสถิติ ฟิลด์ที่ทีมแก้เองเก็บแยกใน content_groups ห้ามเขียนทับค่าต้นทาง

### สถิติและแหล่งที่มา

| ตาราง | ตัวนับหลัก |
|---|---|
| account_observations | `audience_count`, `audience_kind`, `views_count`, `likes_count`, `publications_count` |
| publication_observations | `views_count`, `likes_count`, `comments_count`, `shares_count`, `saves_count` |

ใช้ BIGINT แบบ nullable สำหรับตัวนับทั้งหมด บังคับค่าที่มีให้ไม่ติดลบ ค่าที่ API ไม่รองรับ ไม่เปิดเผย หรือไม่ส่งกลับต้องเป็น NULL ค่าศูนย์ใช้เมื่อได้รับศูนย์จริง ส่งค่าเกินขอบเขต safe integer ของ JavaScript ผ่าน API เป็น decimal string

แต่ละ observation มี `id`, `workspace_id`, parent ID (`account_id` หรือ `publication_id` ตามตาราง), `ingestion_run_id`, `observation_key`, `observed_at`, `fetched_at`, `observation_time_basis`, `source_provider`, `source_api_version`, `access_basis`, `policy_version`, `expires_at`, `metric_status JSONB` และ `metric_definitions JSONB` ที่มีรายการ key/version ที่รองรับแน่นอน

- `observed_at` คือเวลาของสถิติที่ต้นทางระบุ ถ้าไม่ระบุใช้เวลาดึงและบอก `observation_time_basis=fetched_at`
- `metric_status` ระบุ `exact`, `rounded`, `hidden`, `unsupported`, `not_returned` ต่อ metric ต้องสอดคล้องกับการมีหรือไม่มีค่า
- `audience_kind` แยก `followers` กับ `subscribers` ไม่เปลี่ยนชื่อแล้วถือว่ามีความหมายเดียวกัน
- การปัดเศษ subscribers ของ YouTube ต้องปรากฏในข้อมูลคุณภาพ ห้ามแสดงการเปลี่ยนแปลงเป็นจำนวนคนที่แม่นยำ
- เก็บ snapshot ตามเวลา ไม่สร้าง unique ต่อวัน ใช้ view เลือก snapshot ที่มีสิทธิ์ใช้งานล่าสุดในแต่ละวันสำหรับรายงานที่อนุญาต
- ผลต่างของ counter ติดลบอาจเป็นการปรับยอด ต้องไม่บังคับเป็นยอดเพิ่มศูนย์ และต้องพิจารณาความหมายของ metric รายตัว
- ไม่รวม views หรือ audience เป็นผู้ชม/คนที่ไม่ซ้ำข้ามแพลตฟอร์ม

Idempotency ใช้ unique `(workspace_id, parent_id, ingestion_run_id, observation_key)` โดย observation_key คงเดิมเมื่อลองบันทึกผลตอบเดียวกันซ้ำ การดึงใหม่ในรอบใหม่เป็น observation ใหม่

### งานดึงข้อมูลและนโยบายแหล่งข้อมูล

`ingestion_runs` เก็บ UUID งาน, workspace/account/provider, source ที่สั่งงาน, mode, status, start/end, จำนวน request, quota units ที่รายงานได้, จำนวนรายการสำเร็จ/ล้มเหลว, error code ที่ตัดความลับออกแล้ว และ policy/access version ที่ใช้

`account_sync_state` ใช้ unique `(workspace_id, account_id, provider)` เก็บ active run, lease expiry, last success, next due, cursor JSONB ที่จำกัดขนาดและระบุ cursor version คงเงื่อนไขให้ worker ที่เสีย lease เขียนต่อไม่ได้ บันทึกรายการกับ observation ให้ atomic และเลื่อน cursor เฉพาะเมื่อบันทึกทั้งหน้าสำเร็จ

ตัวเชื่อมใช้รูปแบบผลลัพธ์กลางสำหรับ metadata, counter status, pagination และ error แต่คงวิธีคิดโควตาแยก provider อย่าเก็บ API Key/access token ใน JSON ของ cursor, payload หรือ log เริ่มใช้ environment ฝั่ง backend โดยอ้างชื่อ credential configuration เท่านั้น

ความสามารถแยกเป็นสองส่วน `available_metrics` บอกสิ่งที่ provider คืนมา และ policy profile บอก `allowed_operations`, `access_basis`, `retention_days`, `policy_version`, `effective_at`, `reviewed_at` ต้องบันทึกประวัติ version ไม่แก้ค่าเดิมแล้วทำให้ observation เก่าได้สิทธิ์ย้อนหลัง

## เงื่อนไข YouTube ที่ส่งผลต่อแบบ

รุ่นแรกใช้ public API Key และติดป้าย `access_basis=public_api_key` หน้าเว็บแสดงค่าต้นทางแยก YouTube/TikTok พร้อมเวลาที่เก็บ เฉพาะสิ่งที่ได้รับอนุญาตให้ใช้

นโยบาย YouTube ระบุว่าห้ามเก็บสถิติ Non-Authorized เกิน 30 วัน ส่วน metadata ต้อง refresh หรือลบตามข้อกำหนด จึงกำหนดอายุ observation สาธารณะไม่เกิน 30 วันและลบตามกำหนด การ fetch ค่าล่าสุดใหม่ไม่ต่ออายุ snapshot ของค่าประวัติเก่า ไม่สรุปว่าการทำ aggregate หรือเปลี่ยนชื่อตารางทำให้เก็บข้อมูลเดิมต่อได้

การสร้าง metric ใหม่จาก YouTube API Data มีข้อกำหนดและเส้นทางขออนุญาตเฉพาะ รุ่นแรกจึงปิดการคำนวณ YouTube ER, daily growth, combined scores และ derived ranking จนยืนยันสิทธิ์สำหรับ use case นั้น การมี snapshot ในฐานข้อมูลไม่ได้แปลว่าเปิดใช้สูตรเหล่านี้ได้

เพิ่ม policy worker ที่ refresh metadata และลบข้อมูลหมดอายุ รวมถึง caches, raw responses และตารางผลคำนวณที่เกี่ยวข้อง Query ไม่คืนข้อมูลหมดอายุแม้ worker ล่าช้า ต้องกำหนด lifecycle ของ backup และ purge หลัง restore ก่อนเปิดบริการด้วย ห้ามเก็บสำเนา YouTube Data ถาวรในตาราง audit/log หรือไฟล์ export เพื่อข้ามข้อจำกัด

ไม่เก็บ raw API body ทั้งชุดโดยปริยาย บันทึกเฉพาะฟิลด์ที่ใช้งาน การลบ publication cache ต้องถอดความสัมพันธ์ที่อ้าง API identity นั้นอย่างปลอดภัย คงบันทึกที่ทีมเขียนเองได้เฉพาะส่วนที่ไม่คัดลอก API Data หลังหมดอายุ

TikTok RapidAPI ใช้ policy profile อีกชุด ต้องตรวจเงื่อนไขของผู้ให้บริการที่สมัครจริงก่อนนำเข้า schema ใหม่ ไม่ถือว่าการจ่าย RapidAPI ให้สิทธิ์เก็บ/จำหน่ายข้อมูลทุกประเภท

## การแยกข้อมูลระหว่างทีม

FK ลูกใช้ `(workspace_id, parent_id)` และ parent มี unique `(workspace_id, id)` ป้องกันการเชื่อมข้ามทีม การจับคู่ content groups กับ publications ต้องมี creator เดียวกันด้วย จึงเพิ่ม `creator_id` ใน publications และ content_group_items บังคับ publication อ้าง account ผ่าน `(workspace_id, creator_id, account_id)` และ group item อ้างทั้ง group กับ publication ผ่าน `(workspace_id, creator_id, id)` โดย parent มี unique ชุดเดียวกัน การเปลี่ยนเจ้าของบัญชีต้องเป็น operation ที่ย้ายข้อมูลเกี่ยวข้องใน transaction เดียว

Backend สร้าง workspace context จากสิทธิ์ของผู้เรียก ห้ามเชื่อ workspace_id ที่ client ส่งมาโดยลำพัง ผู้เรียกต้องมี membership ใน workspace ก่อนอ่านหรือแก้ข้อมูลส่วนทีม แยกสิทธิ์อ่านรายงานสาธารณะออกจากการแก้ notes, mapping, credentials และ sync

รอบแรก map ข้อมูลเดิมไปหนึ่ง workspace เท่านั้น ก่อนเปิด workspace ที่สองต้องมี authentication/membership enforcement และทดสอบแยกสิทธิ์ครบ Schema เพียงอย่างเดียวไม่ใช่ระบบแยก tenant ที่พร้อมเปิด SaaS

## Index และขอบเขตข้อมูล

- publications `(workspace_id, account_id, published_at DESC, id)` และ unique external ID ตามข้างต้น
- observations `(workspace_id, parent_id, observed_at DESC, id DESC)` และ index `expires_at` เฉพาะข้อมูลที่มีวันหมดอายุ
- ingestion_runs `(workspace_id, account_id, started_at DESC)`
- content_group_items `(workspace_id, content_group_id)` และ unique publication membership
- จำกัดความยาว ID, URL, caption และ cursor ที่ตัวเชื่อม/ฐานข้อมูลตาม payload จริง ไม่อาศัย schema JSONB แบบไม่จำกัด

## แผนย้ายข้อมูลโดยรักษาระบบเดิม

1. เพิ่ม schema ใหม่ใน migration แบบเพิ่มตาราง ทดสอบบนฐานข้อมูลชั่วคราวก่อนรันจริง ยังไม่เปลี่ยน API หรือ job production
2. สร้าง default workspace และ creator เจออเดย์ บันทึกตาราง mapping ของ legacy channel/video/stat IDs ไป UUID ใหม่ พร้อม unique legacy ID ภายใน entity เพื่อรันซ้ำได้
3. ตรวจ counts, NULL และ timestamp ของ TikTok เดิม เปลี่ยนหน่วย duration วินาทีเป็นมิลลิวินาทีแบบชัดเจน เก็บ profile ทุกวันจาก channel_daily_stats และ video observations ตาม fetched_at เดิม
4. ไม่อ้างว่าเป็นค่าที่แน่นอนเมื่อ legacy แยก NULL/ศูนย์ไม่ได้ บันทึก `legacy_unknown` เป็นสถานะคุณภาพเฉพาะการนำเข้า ไม่เดาค่าที่ขาด
5. นำเข้าได้เฉพาะเมื่อกำหนด source/retention profile TikTok แล้ว ถ้าข้อมูลเก่าต้องหมดอายุให้ทำตามนโยบายแทนการรับปากย้ายทุกแถว
6. เปรียบเทียบรายงาน TikTok เก่ากับใหม่แบบอ่านอย่างเดียว ทั้งข้อมูลครบและข้อมูลขาด เปิด API v2 โดยยังไม่เปลี่ยน route เดิม
7. ทดลอง YouTube หนึ่งช่อง ดึง channel, uploads playlist, playlist items และ batch video details เก็บตามสิทธิ์และโควตาจริง ยังไม่ต้องแก้ UI ทั้งชุด
8. ปิดการเขียนจาก sync เดิมก่อนสลับ provider writer ไปฐานใหม่ ใช้ cutover checkpoint และ replay window ที่ idempotent เพื่อเก็บข้อมูลช่วงเปลี่ยนผ่าน ตรวจว่ามีเจ้าของการเขียนเพียงชุดเดียว
9. เปลี่ยน reader เป็นช่วง ๆ คง legacy IDs/routes ผ่าน compatibility mapping จนผู้ใช้เดิมย้ายครบ
10. Rollback ต้องหยุด worker ใหม่ก่อนคืน worker เดิม เก็บ/replay ข้อมูลที่เกิดหลัง cutover ลงรูปแบบเก่าที่รองรับอย่าง idempotent ก่อนเปิด writer เดิม ห้ามอ้างว่าสลับ reader กลับอย่างเดียวแล้วประวัติจะครบ
11. ยังไม่ลบตารางเดิมในรอบนี้ การเก็บ/ลบข้อมูลยังต้องเคารพ retention ของแหล่งข้อมูลทุกชุด

## ลำดับพัฒนาที่เสนอ

1. สรุป schema, policy profile และ acceptance tests ของ migration
2. เพิ่ม schema และ import TikTok บน staging พร้อมรายงานเปรียบเทียบ
3. เพิ่ม YouTube adapter กับ lifecycle การเก็บข้อมูล ทดสอบหนึ่งช่อง
4. เพิ่ม API v2 ที่แสดงค่าต้นทางและคุณภาพข้อมูลตามแพลตฟอร์ม
5. เพิ่มการจับคู่คอนเทนต์แบบ manual และหน้าเทียบค่าต้นทาง
6. พิจารณา owner authorization/สิทธิ์เพิ่มเติมเมื่อทีมต้องการรายงานประวัติและ metric ที่ public API ยังไม่รองรับ

## เกณฑ์ตรวจรับก่อนใช้งานจริง

- external ID เดียวกันต่าง platform ไม่ชน และนำเข้าซ้ำไม่เพิ่มข้อมูลซ้ำ
- FK/query ปฏิเสธการอ่านและเชื่อม publication ข้าม workspace/creator
- provider ไม่ส่ง shares แล้วได้ NULL พร้อม unsupported ไม่แสดงเป็นศูนย์
- YouTube subscribers ที่ปัดเศษไม่ถูกนำเสนอเป็นจำนวนคนเพิ่มที่แม่นยำ
- ข้อมูล YouTube ที่หมดอายุถูกลบและไม่หลุดผ่าน latest views, export, cache หรือ restore
- operation ที่ policy ยังไม่อนุญาตถูกปฏิเสธจาก backend แม้ frontend ส่งคำขอโดยตรง
- sync ล้มเหลวกลางหน้าไม่เลื่อน cursor, retry ไม่ซ้ำ และ worker ที่เสีย lease เขียนไม่ได้
- import รักษาความหมายของเวลาและตัวนับ พร้อมเปรียบเทียบ TikTok Overview เดิมทั้งกรณีครบ/ขาดข้อมูล
- API Key ไม่ปรากฏใน frontend bundle, database payload, logs หรือ error ที่ส่งให้ผู้ใช้
- backup/restore และ cutover/rollback ผ่านการซ้อมก่อนย้าย production

## แหล่งอ้างอิง

- Schema ปัจจุบัน `backend/schema.sql` และ migrations ใน `backend/supabase/migrations`
- รายงานปัจจุบัน `backend/src/services/overview.ts` และสัญญา sync ใน `backend/src/services/syncTypes.ts`
- [YouTube public video queries และ batch 50 IDs](https://developers.google.com/youtube/data/reference/rest/v3/videos/list)
- [YouTube channels และการปัด subscriber count](https://developers.google.com/youtube/data/reference/rest/v3/channels)
- [YouTube Developer Policies หมวด III.E.4 และ III.L](https://developers.google.com/youtube/terms/developer-policies)

ตรวจเอกสารวันที่ 15 ธันวาคม 2026 ต้องตรวจเวอร์ชันข้อกำหนดและสิทธิ์ของ API project อีกครั้งก่อน implementation ที่ใช้ข้อมูลจริง รายละเอียด SQL และผล migration ต้องผ่านขั้นตอนทดสอบที่กำหนดใน implementation plan
