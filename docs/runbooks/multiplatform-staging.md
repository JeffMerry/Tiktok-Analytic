# TikTok foundation: staging rehearsal

ผลซ้อมวันที่ 16 ธันวาคม 2026: ย้ายสำเนา TikTok เข้า `analytics_v2` และตรวจบน PostgreSQL 18 ผ่านแล้ว Production ยังใช้ตารางและ sync เดิม ไม่มีการเพิ่ม YouTube หรือเรียก RapidAPI ในการซ้อมนี้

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

**ยังไม่ใช่ production cutover:** runtime เดิมยังไม่ได้เชื่อมกับ writer ownership/freeze ของ v2 และยังไม่มี production tail-import/reconciliation หรือสวิตช์ writer การเปิด v2 จริงต้องทำส่วนนี้และซ้อมกับ sync runtime เดิมบน staging เพิ่มก่อน ห้ามใช้ fixture rollback กับบัญชีจริง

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

Validation สุดท้าย: backend tests **80/80** และ TypeScript build ผ่าน รวม regression สำหรับ rollback หลายรอบในวันเดียว, metadata refresh, cursor null และ retry ที่ไม่ต่ออายุ metadata หรือย้อน cursor
