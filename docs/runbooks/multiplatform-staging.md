# TikTok foundation: staging rehearsal

ผลซ้อม migration วันที่ 16 ธันวาคม 2026: ย้ายสำเนา TikTok เข้า `analytics_v2` และตรวจบน PostgreSQL 18 ผ่านแล้ว Production ยังใช้ตารางและ sync เดิม ไม่มีการเพิ่ม YouTube รอบ migration ใช้สำเนาข้อมูล ส่วนผล live API ชั่วคราวอยู่ท้ายเอกสาร

## ผลการย้ายข้อมูลจริง

| Entity | แถวที่นำเข้า | ผลเทียบรายแถว |
|---|---:|---|
| channels | 1 | ตรง |
| videos | 943 | ตรง |
| channel_daily_stats | 98 | ตรง |
| video_stats | 4,575 | ตรง |
| รวม | 5,617 | ไม่มี mismatch หรือ rejected row |

ต้นทางถูกอ่านใน read-only consistent snapshot วันที่ 15 ธันวาคม 2026 เวลา 16:52 UTC โดย `pg_dump` ไม่เขียนข้อมูลต้นทาง Backup SHA256 คือ `02751c70a7353d47a760f3e2bc98998b04e4459d81b633dd3ba393b598381e7a`

รอบยืนยันใช้ `STAGING_RUN_ID=multiplatform-20261215-verified`, loopback port `55434` ผลตรวจครอบคลุม counter/NULL, metadata, duration วินาที→มิลลิวินาที, timestamps, mappings, provenance และ Overview 7/30/90 วัน รวมช่วงที่ข้อมูลขาด ข้อมูลนำเข้าติด `legacy_unknown` และบัญชีเป็น `handle_only` ตามหลักฐานที่มี

- dry-run: ไม่มี durable workspace, mapping, checkpoint, account, publication หรือ observation
- จำลองล้มก่อน checkpoint: rollback ทั้ง batch, ไม่มี account/publication/observation และ checkpoint ยังเป็น `{}`
- resume: นำเข้าครบ 5,617 แถว ไม่มีแถวถูกปฏิเสธ
- รันซ้ำ: เพิ่ม 0 แถว ใช้ UUID/mappings เดิม และ verification ผ่านอีกครั้ง
- fingerprint ของตาราง public เดิมทั้งหมดตรงกับ backup ยกเว้น migration ledger ซึ่งเพิ่มสอง migration ตามที่ตั้งใจ

รอบแรก `multiplatform-20261215` ใช้ port `55433` พบว่า `npm.ps1` ไม่ส่งต่อ `--dry-run` จึงเกิด import จริงบน staging นั้น เก็บรอบดังกล่าวไว้สำหรับ writer fixtures แล้ว restore backup เดิมเป็นรอบยืนยันใหม่ตามข้างต้น คำสั่งด้านล่างเรียก `node/tsx` ตรงเพื่อรักษา flags

## เริ่มซ้อมจาก legacy backup ใหม่

รันจาก repository root ต้องมี PostgreSQL binaries ใน `POSTGRES_BIN` (ค่าเริ่มต้น `C:/Program Files/PostgreSQL/18/bin`) และ source credentials ใน `backend/.env` ห้ามคัดลอก credentials ลง Git

```powershell
$env:STAGING_RUN_ID = 'tiktok-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
$env:STAGING_PORT = '55434' # เลือก port ว่าง 55432–55439 สำหรับ named run
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts backup
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts prepare
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts status
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-migrate
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-import --dry-run
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-import --simulate-crash-before-checkpoint
# คำสั่งจำลอง crash ต้อง exit 1; ตรวจ rollback ก่อนรันต่อ
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-import
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-verify
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-import
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-verify
```

แต่ละคำสั่งต้องสำเร็จก่อนเริ่มคำสั่งถัดไป (ยกเว้น simulated crash ที่คาดว่า exit 1) ใช้ run ID เดิมตลอดรอบ ห้ามเรียก `production-migrate`, `staging sync` หรือเปิด scheduler ในการซ้อม import นี้ `staging verify` เดิมใช้ตรวจ live sync จึงใช้แทน `stage-verify` ไม่ได้

Guard ตรวจ state, archive checksum, restore report และ live database/IP/port บน connection เดียวก่อนคืน query ที่เขียนได้ ไม่เลือก write target จาก `DATABASE_URL` ของ production การ restore ที่มี v2 ต้องผ่าน retention purge ก่อน guard อนุญาตใช้งาน

Policy `local-staging-parity-v1` อนุญาตเฉพาะ import/verify สำเนา local ไม่มีสิทธิ์ `sync` และไม่ใช่ข้อสรุปสิทธิ์เก็บข้อมูล production ต้องกำหนด provider/retention profile ที่ตรวจแล้วก่อน rollout จริง

## Writer และ rollback fixtures

ใช้ stage แยกจากรอบยืนยันที่ต้องรักษา fingerprint เดิม เพราะ rehearsal เพิ่มข้อมูลจำลองใน public ด้วย

```powershell
$env:STAGING_RUN_ID = 'multiplatform-20261215'
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-cutover-rehearsal
```

ผล PostgreSQL จริงผ่าน: pause/checkpoint, writer v2, retry หน้าเดิม, rollback/replay ซ้ำ และ parity ของค่าที่ legacy รองรับ ใช้ workspace/account/provider จำลองโดยเฉพาะและไม่มี upstream API ผลซ้อมเพิ่มเติมยืนยันสอง profile runs ในวันเดียว, metadata คลิปเดิมที่แก้แล้ว และ cursor `null`

Legacy เก็บ profile ได้วันละหนึ่งค่า การ replay เลือก snapshot ล่าสุดต่อวัน Bangkok และรักษา intraday history ทั้งหมดไว้ใน v2 Tests ตรวจ lost lease, provider ownership, page rollback/cursor atomicity และ partial status เมื่อเกิดข้อผิดพลาด

**สถานะล่าสุด:** เชื่อม sync runtime เดิมกับ ownership/freeze และ writer v2 บน staging แล้วตามผลในหัวข้อถัดไป Production ยังคงใช้ค่าเริ่มต้น `legacy` การเปิด writer v2 กับฐาน production ยังปิดอยู่ ห้ามใช้ fixture rollback กับบัญชีจริง

## Backup และ restore ทั้งสอง schema

```powershell
$env:STAGING_RUN_ID = 'multiplatform-20261215-verified'
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts stage-backup
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts stage-restore-backup
```

ซ้อมกับ PostgreSQL จริงแล้ว dump/restore ครบ `public` และ `analytics_v2` รวม 24 ตาราง ตรวจ counts/fingerprints, migration ledger และ validated constraints จากนั้น purge ข้อมูลหมดอายุก่อนเปิด reader ฐานที่ restore ใช้ชื่อใหม่เสมอ ไม่ทับฐานยืนยันหรือ backup pointer ต้นทาง Readers/schedulers ยังคงปิด

Backup ทั้งสอง schema มี SHA256 `17ad1b57ef31cec2ad4f59a2a0c5a241d80de1abb6e33d5a9c90a93cc9fbe9a4` และทดสอบทาง `prepare` ปกติอีกครั้งใน run `multiplatform-v2-restore-20261216` port `55435` ซึ่ง restore/purge สำเร็จและผ่าน live guard เช่นกัน รอบ restore v2 นี้ใช้ตรวจการกู้คืน ไม่ต้องนำเข้า legacy ใหม่ซ้ำ

Retention ลบ observations/mappings ที่หมดอายุ รวมถึง publication cache และ matching edges ที่อ้าง API identity หมดอายุ เก็บ notes/content groups ของทีม และ account UUID/configuration ที่ทีมกรอกเองไว้ Tests ตรวจทั้ง FK และข้อมูล public เดิมที่ไม่ถูกแก้

`requireWorkspaceContext` เตรียมไว้สำหรับ API v2 ในอนาคต ตรวจ bearer token เดิมกับ `SYNC_API_TOKEN` และเลือก `DEFAULT_WORKSPACE_ID` จาก server เท่านั้น คำขอสลับ workspace ถูกปฏิเสธ ยังไม่มี public v2 routes หรือ multi-team login

## หลักฐานและการเปิด stage อีกครั้ง

รายงานจริงเก็บใน `.local/staging-runs/<run-id>/staging-postgres/` ซึ่ง Git ignore:

- `restore-report.json`, `multiplatform-migration-report.json`
- `multiplatform-dry-run-report.json`, `dry-run-durable-counts.json`
- `crash-before-checkpoint-report.json`, `first-import-report.json`
- `first-verification-report.json`, `multiplatform-import-report.json`, `multiplatform-verification-report.json`
- `public-preservation-report.json`
- `rehearsal-backup.json`, `tiktok_rehearsal_*-restore-report.json`
- รอบ fixtures: `multiplatform-cutover-report.json`, `multiplatform-cutover-update-report.json`

ไฟล์ state และ `.env.staging` มีรหัสผ่าน local ห้ามแชร์หรือ commit ใช้ `staging.ts start` / `staging.ts stop` กับ run ID ที่ต้องการเพื่อควบคุมเฉพาะ cluster นั้น เก็บ artifacts ไว้หลังหยุด PostgreSQL

ผล staging นี้เป็นหลักฐานการย้ายสำเนา ไม่ได้เพิ่มความครบถ้วนของประวัติ TikTok ที่ต้นทางไม่เคยมี และไม่เปลี่ยน route/UI หรือพฤติกรรม sync ของ production

หลังซ้อมหยุด cluster ที่สร้างในงานนี้ทั้งสามรอบแล้ว ข้อมูลและรายงานยังอยู่ครบ ใช้ run ID เดิมกับ `staging.ts start` เพื่อเปิดกลับ ไม่มีการหยุด application ของผู้ใช้หรือบริการ production

Validation รอบ migration แรก: backend tests **80/80** และ TypeScript build ผ่าน รวม regression สำหรับ rollback หลายรอบในวันเดียว, metadata refresh, cursor null และ retry ที่ไม่ต่ออายุ metadata หรือย้อน cursor

## เชื่อม runtime และซ้อม cutover — 16 ธันวาคม 2026

`SyncService` ใช้ provider contract เดิมทั้ง legacy/v2 ผ่าน runtime factory เดียวกัน `start`, `run`, `status` และรูปแบบผลลัพธ์เดิมยังใช้ได้ ส่วน v2 บันทึกทั้งหน้าและ cursor ใน transaction เดียว พร้อม request count, heartbeat, progress, daily dedup และ partial/error status

| SYNC_WRITER_MODE | เป้าหมายและเงื่อนไข |
|---|---|
| `legacy` | ค่าเริ่มต้น ใช้ database/config เดิม ไม่ query v2 เพิ่ม |
| `staging-legacy` | เปิด verified local stage, scheduler ต้อง off, เลือก workspace ฝั่ง server และตรวจ writer ownership ทุกครั้ง |
| `staging-v2` | verified local stage และ scheduler off เช่นกัน ต้องระบุ workspace/provider/policy ฝั่ง server |

ทั้งสอง staging modes ใช้ `STAGING_RUN_ID`, `SYNC_SCHEDULER_MODE=off` และ `SYNC_WORKSPACE_ID` ส่วน `staging-v2` ใช้ `SYNC_PROVIDER_ID=tiktok_rapidapi`, `SYNC_POLICY_VERSION` และ `SYNC_ACCESS_BASIS` ที่ตรงกับ policy ด้วย Facade ที่ใช้ TikWM adapter ปฏิเสธ provider ID อื่นก่อนเรียก API ส่วน fixture injection ระบุ provider จำลองได้โดยชัดเจน Policy import/verify เดิมไม่อนุญาต live sync และรอบนี้ไม่ได้เพิ่มสิทธิ์นั้นให้ production

Shared data runtime รุ่นใหม่เลือกฐานเดียวสำหรับ sync, reader, health, rate limits และ image lookup โดยอัตโนมัติใน staging modes แล้ว ไม่ต้องชี้ `DATABASE_URL` ไปยัง stage แยกเอง ดู [staged serving reader](staged-serving-reader.md) สำหรับ versioned API และข้อจำกัดด้าน frontend การซ้อมเดิมด้านล่างใช้ provider จำลอง ไม่แก้ `backend/.env` และไม่มี upstream requests

### ผล PostgreSQL จริง

รอบใหม่ `runtime-cutover-20261216` port `55436` restore จาก v2 backup ที่ตรวจแล้ว (`17ad1b57…cc9fbe9a4`) เพิ่มเฉพาะ migration `20261216020000_legacy_observation_revisions.sql` บน local stage ไม่มีการเชื่อมฐาน production

1. ให้ legacy runtime เริ่มงานและถือ lease จากนั้นพักการรับงานใหม่ งานเดิมยังทำจนจบได้
2. เก็บ high-water checkpoint และนำเข้า tail: เพิ่ม 4 รายการ, ปรับ 2 รายการ, คงเดิม 5,615 รายการ ก่อนเปิด writer v2
3. เรียก v2 ผ่าน `SyncService` เดิม แล้วเริ่ม rollback ขณะ worker ยังทำงานอยู่ งานใหม่ถูกกันไว้ ส่วน worker เดิมจบได้
4. Replay ข้อมูลและ metadata กลับ public, คืน sequence/cursor และ run audit history ตรวจค่ารายแถวกับ Overview 7/30/90 วันก่อนคืน ownership ให้ legacy
5. เรียก rollback ซ้ำ: จำนวนข้อมูล/mappings/runs ไม่เพิ่ม และ legacy รับ lease ใหม่ได้

ใช้ provider จำลอง 4 requests ผ่าน contract เดิม ไม่มี upstream API requests Snapshot ที่ถูกแทนจาก legacy daily upsert ถูกเก็บใน `legacy_observation_revisions` โดยผูกกับ observation UUID จึงรักษาประวัติได้แม้ค่าตัวนับกลับมาเท่าเดิมในหลายรอบ

ทดสอบ fault injection เพิ่ม: ล้มหลัง tail import ก่อนเปิด v2 จะคง writer เป็น paused และ retry ไม่สร้าง observation ซ้ำ; ล้มกลาง replay จะ rollback ข้อมูล public ทั้งชุดและพัก admission ไว้จน replay ใหม่สำเร็จ ทดสอบ recurring fingerprints, provider binding และการกั้น worker ที่เสีย lease ด้วย

Backup หลัง runtime rehearsal ครบ **25 ตาราง** รวม revision history มี SHA256 `913f56c77f9532e6ed1817e7dfdf7815765b099f88ed6af379f18dfc609ac6ff` Restore เป็นฐานใหม่ผ่าน exact inventory, validated constraints และ retention purge แล้ว

### ซ้อมใหม่โดยไม่ใช้ฐานที่รันไปแล้ว

คำสั่งนี้เปลี่ยนข้อมูลใน stage จึงต้องสร้าง named run ใหม่จาก backup เดิมที่ยังไม่ผ่าน runtime rehearsal และมี imported TikTok account หนึ่งบัญชี:

```powershell
$env:STAGING_RUN_ID = 'runtime-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
$env:STAGING_PORT = '55436' # ต้องเป็น port ว่าง
New-Item -ItemType Directory -Force ".local/staging-runs/$env:STAGING_RUN_ID" | Out-Null
Copy-Item -LiteralPath .local/staging-runs/multiplatform-20261215-verified/staging-postgres/rehearsal-backup.json -Destination ".local/staging-runs/$env:STAGING_RUN_ID/latest-backup.json"
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts prepare
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-migrate
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-runtime-cutover-rehearsal
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts status
```

ต้องตรวจ exit code แต่ละคำสั่งก่อนทำต่อ CLI เปิด control connection และ worker connection ที่ guard ตรวจว่าเป็น stage เดียวกัน รายงานอยู่ที่ `runtime-cutover-report.json` และ backup/restore reports ใน run directory เก็บ credential-bearing state ไว้ใน `.local` เท่านั้น

การซ้อมนี้พิสูจน์ runtime/cutover บน staging ด้วยข้อมูลจำลองที่เขียนลงสำเนาจริง Production ยังไม่เปิด v2 และยังไม่เพิ่ม YouTube ขั้น live API/production rollout ต้องใช้ provider policy ที่ตรวจแล้วและอนุมัติ rollout แยกต่างหาก


Validation หลังเชื่อม runtime: backend tests **92/92**, TypeScript build และ diff whitespace check ผ่าน ไม่มีการเปลี่ยน frontend/API response contract รายงานล่าสุดอยู่ใน `.local/staging-runs/runtime-cutover-20261216/staging-postgres/runtime-cutover-report.json`

หยุด cluster `runtime-cutover-20261216` หลังยืนยันผลแล้ว ข้อมูล/backup/reports ยังอยู่ครบ เปิดอีกครั้งด้วย run ID เดิมและ `staging.ts start` ได้ โดยสถานะหลังซ้อมเป็น legacy ownership

## Live TikTok functional test

ตรวจเงื่อนไขสาธารณะของ RapidAPI/TikWM และซ้อม live API บนสำเนาชั่วคราวแล้ว: **3 requests / HTTP 200 ทั้งหมด**, ตรวจ **63 คลิป / 2 หน้า** รวม profile, cursor, metadata/stat values, rollback และ Overview 7/30/90 ผ่าน Scheduler off และไม่แก้ฐาน production

หลังตรวจหยุดและลบเฉพาะ cluster ชั่วคราวของรอบ live สำเร็จ เก็บเพียงรายงานสรุปกับ fixed budget ledger ไม่มี raw response หรือ backup ของข้อมูล live การซ้อมนี้ไม่ได้อนุมัติ retention/การเก็บประวัติ production ดู [policy review และหลักฐาน](rapidapi-live-policy-review.md) ก่อนเปิด live storage ถาวร

Backend tests หลังเพิ่ม live safeguards: **101/101** และ build ผ่าน ยังไม่เพิ่ม YouTube และไม่ได้ deploy

แผนขั้น production อยู่ที่ [rollout](production-rollout.md), [monitoring](production-monitoring.md) และ [rollback](production-rollback.md) โดยแยกสิ่งที่ซ้อมผ่านออกจาก production capabilities ที่ยังต้อง implement ทุกแผนยังเป็น NO-GO จน gates ผ่านและมีอนุมัติรอบ execution
