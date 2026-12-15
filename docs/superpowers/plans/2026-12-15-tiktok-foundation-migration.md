# TikTok Foundation and Staging Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Execute inline with review checkpoints after each task.

**Goal:** ย้ายสำเนาข้อมูล TikTok เดิมเข้าโครงสร้างหลายแพลตฟอร์ม และพิสูจน์ความครบถ้วนบน staging ก่อนเริ่มเพิ่ม YouTube

**Architecture:** เพิ่ม `analytics_v2` ใน PostgreSQL เดิม ใช้ public tables ที่ restore เป็นแหล่ง import แบบอ่านอย่างเดียว ระหว่างทดสอบ production ยังใช้ writer และ reader เดิม งาน sync v2 และ cutover เป็นขั้นแยกหลังผล staging ผ่าน

**Tech Stack:** Node.js 22, TypeScript ตาม backend เดิม, PostgreSQL, pg, node:test ผ่าน tsx และ PGlite สำหรับ integration fixtures

**Spec:** `docs/superpowers/specs/2026-12-15-multiplatform-data-design.md`

## Global Constraints

- ผู้ใช้เลือก workspace สำหรับทีมเจออเดย์ และเผื่อหลายทีมในอนาคต เริ่ม default workspace เดียว
- ใช้ TikTok RapidAPI เดิม และเพิ่ม YouTube Data API ภายหลังผล TikTok staging ผ่าน
- เก็บ UUID ภายใน, external ID เป็น string, counter เป็น nullable BIGINT, timestamp เป็น TIMESTAMPTZ
- ข้อมูลที่ไม่มีให้เป็น NULL พร้อมเหตุผล ข้อมูลเก่าที่แยก zero/missing ไม่ได้ใช้ `legacy_unknown`
- ไม่แก้ migration ที่เคย apply และไม่ลบตาราง public เดิม
- ภารกิจของเอกสารนี้เป็นแผน ยังไม่เรียก migration, backup, restore หรือ API จริงในขั้นเขียนแผน
- ไม่รวมไฟล์ติดตั้งเครื่องมือใน `.github/agents`, `.github/hooks`, `.github/skills`
- รันคำสั่งจาก repository root เว้นแต่ระบุ workdir อื่น เก็บรายงานจริงใน `.local/` ที่ Git ignore แล้ว

## แผนที่ไฟล์

| ชุด | ไฟล์ | ความรับผิดชอบ |
|---|---|---|
| Contracts | `backend/src/multiplatform/contracts.ts` | metric status, IDs, error/result และข้อมูล mapping |
| Schema | `backend/supabase/migrations/20261216000000_multiplatform_foundation.sql` | ตารางกลาง, FK, unique, indexes และ policy versions |
| Schema snapshot | `backend/schema.sql` | schema bootstrap ที่ตรงกับ migration เมื่อสร้างฐานใหม่ |
| Import | `backend/src/multiplatform/importTikTok.ts` | อ่าน legacy ที่ inject query เขียนเฉพาะ v2 แบบรันซ้ำได้ |
| Verify | `backend/src/multiplatform/verifyTikTok.ts` | counts, values, timestamps, fingerprints และ parity |
| Read | `backend/src/multiplatform/readTikTokOverview.ts` | อ่าน v2 และแปลงเป็น input ของ buildOverview เดิม |
| Stage guard | `backend/src/multiplatform/stagingContext.ts` | ตรวจ state/restore manifest และสร้าง connection ไป staging เท่านั้น |
| Stage CLI | `backend/src/multiplatform/cli.ts` | migrate/import/verify/rollback rehearsal บน staging |
| Writer | `backend/src/multiplatform/tiktokWriter.ts` | persistence v2 ที่ใช้ lease/cursor และ provider contract เดิม |
| Rollout | `backend/src/multiplatform/cutover.ts` | checkpoint, writer ownership และ replay สำหรับ rollback |

ทุกไฟล์ในตารางเป็นไฟล์ที่จะสร้าง ยกเว้น schema.sql และไฟล์เดิมที่ระบุในแต่ละ task อย่าอ้างว่ามี CLI ใหม่อยู่แล้วก่อน implement

## Task 1 — สัญญาข้อมูลและฐานทดสอบ

**Files:** สร้าง `backend/src/multiplatform/contracts.ts`, `backend/tests/multiplatform-contracts.test.ts`, `backend/tests/fixtures/multiplatform.ts`

**Interfaces:**

```ts
type MetricStatus = 'exact' | 'rounded' | 'hidden' | 'unsupported' | 'not_returned' | 'legacy_unknown';
type MetricValue = { value: string | null; status: MetricStatus };
type StageIdentity = { database: string; port: number; backupSha256: string };
type ImportReport = {
  migrated: Record<string, number>;
  unchanged: Record<string, number>;
  rejected: { entity: string; legacyId: string; reason: string }[];
};
// Conversion takes a pg integer/string/NULL, and never invents an exact legacy value.
function legacyCounter(value: unknown): MetricValue;
```

- [x] เขียน test ให้ NULL คง NULL, zero คง zero แต่สถานะ legacy_unknown, ค่า string `9007199254740993` ไม่เสีย precision และค่าติดลบถูก reject
- [x] Run `npx tsx --test tests/multiplatform-contracts.test.ts` โดยตั้ง workdir เป็น backend ต้อง fail ด้วย contract ที่ยังไม่มี แล้วใช้คำสั่งเดียวกันหลัง implement
- [x] Implement conversion ด้วย BigInt validation และส่ง decimal string ห้าม Number(value) ก่อนตรวจ integer precision
- [x] สร้าง fixture สอง workspace/สอง creator, คลิปซ้ำ external ID คนละ platform, metadata ไม่มีวันโพสต์, stats หลายครั้งในวันเดียว และค่าที่ขาด
- [x] Run test อีกครั้งให้ผ่าน และ commit `feat(backend): define multiplatform data contracts`

ตัวอย่าง assertion ที่ต้องมีใน test

```ts
assert.deepEqual(legacyCounter(null), { value: null, status: 'legacy_unknown' });
assert.deepEqual(legacyCounter(0), { value: '0', status: 'legacy_unknown' });
assert.equal(legacyCounter('9007199254740993').value, '9007199254740993');
assert.throws(() => legacyCounter(-1));
```

## Task 2 — เพิ่ม schema โดยไม่เปลี่ยนระบบเดิม

**Files:** สร้าง migration ตามแผนที่ไฟล์และ `backend/tests/multiplatform-schema.test.ts` แก้ `backend/schema.sql`, `backend/tests/migrations.test.ts`

**Consumes:** ชนิดข้อมูลจาก Task 1 และ schema ที่อนุมัติ

**Produces:** ตารางใน analytics_v2 ดังนี้ workspaces, workspace_members, creators, platform_accounts, publications, content_groups, content_group_items, account_observations, publication_observations, ingestion_runs, account_sync_state, source_policy_versions, legacy_mappings, import_batches และ writer_ownership

- [x] เขียน integration test เรียก applyMigrations บน PGlite fixture ตรวจ FK ข้าม workspace/creator, duplicate external ID, NULL metric, negative counter และ replay migration
- [x] กำหนด composite unique/FK ตาม spec รวมทั้ง observation ต้องอ้าง ingestion run ของ workspace/account เดียวกับ parent
- [x] สร้าง `legacy_mappings` unique `(source_instance, entity, legacy_id)` เก็บ target UUID และ source fingerprint ใช้ source_instance เดิมเมื่อ restore/import ชุดเดิมซ้ำ
- [x] สร้าง `import_batches` เก็บ source checksum, high-water IDs, progress, rejected count และ status เพื่อ resume หลัง crash
- [x] เก็บ source_policy_versions แบบ immutable มี provider, access_basis, allowed_operations, retention_days, effective_at และ reference ที่ตรวจได้ ฟิลด์ที่เลื่อนอายุข้อมูลเก่าต้องไม่แก้สิทธิ์ย้อนหลัง
- [x] ใส่ CHECK ให้ metric_status สอดคล้องกับ value และสถานะ legacy_unknown ใช้เฉพาะ imported observations
- [x] Run failing test แล้วเพิ่ม SQL ให้ผ่าน โดยใช้ pg gen_random_uuid และ FK ฝั่งฐานข้อมูล
- [x] แก้ assertion จำนวน migration ที่ hardcode `3` ให้คำนวณจากรายการ migration ที่ runner จะ apply และตรวจ ledger/version จริงเพิ่มเติม
- [x] Run `npm --prefix backend test` และ `npm --prefix backend run build`
- [x] Commit `feat(database): add multiplatform foundation schema`

ตัวอย่างความล้มเหลวที่ต้องทดสอบ

```ts
await assert.rejects(insertPublication({ workspace: teamA, account: accountOfTeamB }));
await assert.rejects(matchContent({ group: creatorAGroup, publication: creatorBVideo }));
assert.deepEqual(await applyMigrations(query), []); // second invocation
```

ชื่อ insertPublication/matchContent ใน snippet คือ helper ของไฟล์ test ที่สร้างใน task นี้ ใช้ parameterized INSERT ตรวจ constraint จริง

## Task 3 — Guard และ CLI สำหรับ staging

**Files:** สร้าง stagingContext.ts, cli.ts, `backend/src/multiplatform/stagingPaths.ts` และ `backend/tests/multiplatform-staging.test.ts` แก้ `backend/package.json` และ `backend/src/staging.ts`

**Interfaces:** `openVerifiedStage(root: string): Promise<{ identity: StageIdentity; query: DatabaseQuery; close(): Promise<void> }>` โดย DatabaseQuery ใช้ type import จาก config/db และไม่ใช้ default live database singleton

- [x] เพิ่ม script `multiplatform` เป็น `tsx src/multiplatform/cli.ts`
- [x] เขียน test ปฏิเสธ state/restore manifest checksum ไม่ตรง, host/port ไม่ใช่ local stage, database name ไม่ตรง state และคำสั่งที่ไม่รู้จัก ก่อนเริ่ม write transaction
- [x] สร้าง `resolveStagePaths(root, runId)` ใน stagingPaths.ts ถ้าไม่มี runId ให้ใช้ path เดิม ถ้ามีให้ยอมรับเฉพาะ `[a-zA-Z0-9_-]{1,80}` และใช้ `.local/staging-runs/<runId>/staging-postgres` กับ backup pointer ภายใน run directory เดียวกัน ห้าม path traversal
- [x] ให้ staging.ts และ stagingContext.ts ใช้ resolver เดียวกันผ่าน `STAGING_RUN_ID` เพื่อสร้างรอบซ้อมใหม่โดยไม่ลบหรือเขียนทับ stage เก่า ทดสอบ default path เดิมยังทำงาน
- [x] อ่าน state.json, backup pointer และ restore-report.json จาก paths ที่ resolve แล้ว ผ่าน validator ที่ตัด secret ออกจาก error
- [x] ตรวจ PostgreSQL identity ด้วย `SELECT current_database(), inet_server_addr(), inet_server_port()` เทียบ state และข้อกำหนด loopback ของเครื่อง stage ห้ามเลือก target จาก DATABASE_URL ที่ใช้กับ production
- [x] Implement `stage-migrate` ให้เรียก applyMigrations เฉพาะ connection ที่ guard ผ่าน และ `status` ที่แสดง identity/checksum แบบไม่แสดง password
- [x] Run `npx tsx --test tests/multiplatform-staging.test.ts` ใน backend ให้ผ่าน และ commit `feat(staging): guard multiplatform migration targets`

## Task 4 — Import TikTok ที่รันซ้ำและ resume ได้

**Files:** สร้าง importTikTok.ts และ `backend/tests/multiplatform-import.test.ts` แก้ cli.ts

**Interface:** `importLegacyTikTok(query: DatabaseQuery, options: { sourceInstance: string; backupSha256: string; batchSize: number; dryRun: boolean; policyVersionId: string }): Promise<ImportReport>`

- [x] เขียน test ใช้ fixtures จริงของ public tables แล้ว import ซ้ำ ตรวจ UUID mapping เดิม, จำนวนแถวไม่เพิ่ม, metric ไม่เปลี่ยน, หน่วย duration และ fetched_at ตรงต้นทาง
- [x] กำหนด default batchSize 1000, ใช้ advisory lock ต่อ sourceInstance และ keyset pagination ตาม legacy ID ภายใต้ staging ที่ไม่มี writer
- [x] ใน transaction แต่ละ batch สร้าง entity และ mapping คู่กัน แล้วบันทึก checkpoint หลังทุก entity/observation ของ batch สำเร็จเท่านั้น
- [x] Map channels เป็นบัญชี tiktok แบบ handle_only เมื่อไม่มี verified permanent ID และ map videos ผ่าน legacy mappings
- [x] Map duration วินาทีเป็น duration_ms ด้วย integer conversion Map record_date เดิมแยกจาก observed_at/fetched_at เพื่อไม่สร้างเวลาเที่ยงคืนที่ไม่เคยวัดจริง
- [x] สถิติ imported สร้าง ingestion_runs ชนิด `legacy_import` ต่อ import batch ใช้ observation_key จาก entity/legacy-stat-ID และรักษา source timestamp ทุกแถว
- [x] ประวัติ sync เดิมเก็บเป็น legacy provenance ใน import report ไม่ย้าย active lease ของ production มาเปิดใช้งาน งานใหม่บน staging ต้องอยู่ idle
- [x] reject แถวที่ reference ขาด, count ติดลบ หรือ timestamp ใช้ไม่ได้ลงรายงานด้วย internal ID ให้ transaction แถวนั้นไม่สร้างข้อมูลครึ่งชุด ไม่เดาค่ามาทดแทน
- [x] `dryRun` ใช้ transaction ที่ rollback ทุก batch และไม่เลื่อน durable checkpoint ทดสอบเทียบ target counts ก่อน/หลัง
- [x] Inject failure หลังบันทึกข้อมูลก่อน checkpoint แล้วตรวจ rollback/retry ได้แถวครบไม่ซ้ำ
- [x] เพิ่ม CLI `stage-import --dry-run` และ `stage-import` ที่เรียก guard เสมอ บันทึกรายงาน `.local/staging-postgres/multiplatform-import-report.json`
- [x] Run `npx tsx --test tests/multiplatform-import.test.ts` ใน backend และ commit `feat(migration): import legacy TikTok data idempotently`

## Task 5 — ตรวจค่ารายแถวและรายงาน Overview

**Files:** สร้าง verifyTikTok.ts, readTikTokOverview.ts, `backend/tests/multiplatform-parity.test.ts` แก้ cli.ts

**Interfaces:** `readV2TikTokOverview(query, accountId, days, now)` คืน shape เดิมของ getOverview และ `verifyLegacyTikTok(query, sourceInstance, now)` คืน counts/value/parity mismatches แบบ machine-readable

- [x] เขียน test fixture 7/30/90 วัน มี baseline ขาด, daily gap, counter correction, unknown posted_at และหลาย snapshot ในวันเดียว
- [x] Reader เลือก boundary ตาม Asia/Bangkok และ latest intraday ตามเวลา/ID ก่อนส่งเข้า buildOverview เดิม ไม่เปลี่ยนสูตรเก่าใน task นี้
- [x] Verify ทุก legacy mapping, nullable metadata, counter, duration conversion และ timestamp ไม่ใช้เพียง COUNT หรือยอดรวมที่หักล้างกันได้
- [x] ตรวจ public fingerprints ก่อนและหลัง import ภายใน restored staging dataset เดียวกัน ห้ามใช้ live source ที่ยังมี cron เขียนอยู่เป็นหลักฐานว่าตัว import ทำข้อมูลเปลี่ยน
- [x] เทียบ profile, period, previous, comparison, daily, cohort, topVideos และ topGainers โดย normalize UUID กลับ legacy ID และตัดเฉพาะ generatedAt ที่ตั้งเวลาทดสอบต่างกัน
- [x] อนุญาตความต่างที่ตั้งใจเพียง metric_status เพิ่มใหม่ ส่วนค่า/ความหมายเดิมต้องตรง ถ้า legacy มีค่าที่พิสูจน์ไม่ได้ให้แยก coverage และไม่อ้าง parity ผ่านทั้งชุด
- [x] เพิ่ม CLI `stage-verify` exit 1 เมื่อมี mismatch หรือ rejected rows ที่ยังไม่ถูกแก้ บันทึกรายงาน `.local/staging-postgres/multiplatform-verification-report.json`
- [x] Run parity tests ให้ผ่าน และ commit `test(migration): verify TikTok history and report parity`

## Task 6 — ซ้อมกับสำเนาข้อมูลจริงบน PostgreSQL staging

**Files:** เพิ่ม `docs/runbooks/multiplatform-staging.md` แก้ `README.md` ให้แยกคำสั่งเก่ากับใหม่

- [x] Run backup/prepare ของระบบเดิมตาม runbook เมื่อมี PostgreSQL binaries และ source credentials พร้อม ใช้ read-only source snapshot เดิม
- [x] Run เฉพาะ CLI ใหม่ด้านล่าง หลัง Task 3–5 สร้างคำสั่งเหล่านี้แล้ว

```powershell
$env:STAGING_RUN_ID = 'multiplatform-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
npm --prefix backend run staging -- backup
npm --prefix backend run staging -- prepare
npm --prefix backend run multiplatform -- status
npm --prefix backend run multiplatform -- stage-migrate
npm --prefix backend run multiplatform -- stage-import --dry-run
npm --prefix backend run multiplatform -- stage-import
npm --prefix backend run multiplatform -- stage-verify
npm --prefix backend run multiplatform -- stage-import
npm --prefix backend run multiplatform -- stage-verify
```

รายงานใน named run ใช้ `.local/staging-runs/<STAGING_RUN_ID>/staging-postgres/` เก็บ STAGING_RUN_ID เดิมในทุกคำสั่งของรอบนั้น resolver ต้องถูก implement ก่อนใช้คำสั่งชุดนี้

- [x] dry-run ต้องไม่สร้าง durable data, การ import รอบสองต้องไม่เพิ่มแถว และ verification ทั้งสองรอบต้องไม่มี mismatch
- [x] ทดสอบ crash/resume ด้วย fault injection เฉพาะ staging แล้วตรวจไม่สูญหายหรือซ้ำ เทียบ checksum กับ backup ที่ restore ทุกครั้ง
- [x] เก็บ reports ใน `.local/` เก็บใน Git เฉพาะสรุป counts/checksums ที่จำเป็นและไม่มีข้อมูลลับ
- [x] ไม่เรียก `staging -- verify` เดิมเป็นตัวตรวจ migration นี้ เพราะมันกำหนดให้มี live sync สำเร็จสองรอบ และไม่เรียก `staging -- sync` ในขั้น import
- [x] ไม่เรียก production-migrate หรือเปิด scheduler ระหว่างซ้อม ผล stage-verify ที่ยังมีปัญหาต้องแก้ก่อนเริ่มแผน YouTube
- [x] Commit runbook และผลสรุป `docs: record TikTok staging migration rehearsal`

## Task 7 — Writer v2 และ rollback rehearsal

ทำหลัง Task 6 ผ่าน โดยยังทดสอบผ่าน provider fixture ก่อน live API เป็นเงื่อนไขก่อนนำ writer v2 ขึ้น production แต่ไม่จำเป็นต้อง deploy production ก่อนเริ่มออกแบบ YouTube adapter

**Files:** สร้าง tiktokWriter.ts, cutover.ts, `backend/tests/multiplatform-sync.test.ts`, `backend/tests/multiplatform-cutover.test.ts` แก้ syncRuntime.ts เฉพาะเพื่อเลือก writer ผ่าน backend config ที่ default legacy

**Interfaces:** writer มี acquire/saveProfile/savePublication/commitPage/finish โดยทุก mutation รับ `{workspaceId, accountId, runId, leaseToken}` และตรวจ ownership ใน transaction ส่วน provider ยังคง TikTokProvider เดิม

- [x] เขียน tests ให้ lease หมดอายุหรือ worker ถูกแทนที่แล้วเขียนไม่ได้, หน้าล้มเหลวไม่เลื่อน cursor และ profile สำเร็จแต่คลิปไม่ครบได้ partial
- [x] เพิ่ม observation และ commitPage transaction ให้ cursor update หลัง publication ทุกตัวบันทึกสำเร็จ
- [x] ใช้ active provider กับ writer_ownership ต่อ account เพื่อป้องกัน writer สองตัว แม้ใช้ provider คนละชื่อ
- [x] Implement cutover ที่หยุดการรับ run ใหม่จาก legacy รอ lease งานเดิมจบ/หมดอายุ แล้วเก็บ high-water checkpoint ก่อน import tail สุดท้ายและเปิด writer v2
- [x] Implement rollback ที่หยุด v2, replay ข้อมูลหลัง checkpoint ลง public สำหรับ TikTok พร้อม restore sequence และ cursor ที่รองรับ แล้วเปิด legacy หลังตรวจความครบถ้วน
- [x] ซ้อม cutover, มี writes ใหม่, rollback, replay ซ้ำ บน staging ด้วย fixtures และตรวจ full parity หลังทุกช่วง
- [x] เพิ่ม stage-cutover-rehearsal CLI ทดสอบบน local stage และบันทึก report การกำหนด production cutover เป็นขั้น rollout แยก ไม่มีคำสั่ง deploy อัตโนมัติในแผนนี้
- [x] Run backend suite/build แล้ว commit `feat(sync): add staged v2 writer and reversible cutover`

## Task 8 — ความพร้อมก่อนเพิ่ม YouTube และ rollout

**Files:** แก้ staging.ts, cli.ts, README.md และเพิ่ม `backend/tests/multiplatform-backup.test.ts`

- [x] เมื่อ v2 เริ่มมีข้อมูลจริง ปรับ inventory, pg_dump/restore และรายงานให้ครอบคลุมทั้ง public กับ analytics_v2 โดยใช้ schema-qualified table identities
- [x] ทดสอบ restore กลับได้ทั้ง FK, migration ledger และข้อมูล v2 พร้อมทดสอบ retention purge ก่อนเปิด reader หลัง restore
- [x] สร้าง `backend/src/multiplatform/workspaceContext.ts` และ `backend/tests/workspace-context.test.ts` ให้ `requireWorkspaceContext` เริ่มจาก requireToken ของ security.ts และ `DEFAULT_WORKSPACE_ID` ที่กำหนดฝั่ง server ตัว token อ่าน backend config เท่านั้น ไม่ใช้ workspace_id จาก client และทดสอบ token ผิด/ไม่ตั้งค่า/สลับทีมถูกปฏิเสธ
- [x] Context ของรอบแรกเป็น operator ของ default workspace เท่านั้น ยังไม่เปิด multi-team login ก่อนเปิดทีมที่สองให้เพิ่ม verified issuer/subject membership flow และทดสอบ separation ตาม spec นี่เป็น implementation ของขอบเขตทีมหนึ่งที่ส่งต่อให้ API v2 ในแผน YouTube
- [x] เพิ่ม capability status บอกว่า TikTok v2 staging ผ่านหรือยัง โดยไม่เปิด public API สำหรับ staging database
- [x] Run `npm --prefix backend test`, `npm --prefix backend run build`, `npm --prefix frontend run lint`, `npm --prefix frontend run build` เมื่อมีการแก้ endpoint ที่ frontend ใช้
- [x] Commit `feat(ops): include multiplatform data in verified backups`

## Dependency และเกณฑ์จบแผน

Task 1 → 2 → 3 → 4 → 5 → 6 เป็นเส้นทาง migration staging ต้องผ่านก่อนเริ่มแผน YouTube Task 7–8 ทำก่อนเปิด writer/reader v2 ใน production

จบแผนเมื่อมีผลซ้อมที่ตรวจสอบได้ ข้อมูล TikTok เดิมไม่ถูกแก้โดย import, v2 ค่าตรง, replay ไม่มีข้อมูลซ้ำ และ rollback ผ่าน หากยังไม่มี credentials/binaries ให้จบ unit/integration work ที่ทำได้และรายงานว่าการซ้อมข้อมูลจริงยังไม่ผ่าน ห้ามเขียนว่า staging ผ่านจาก fixtures อย่างเดียว

## Self-review

แผนครอบคลุม identity, tenancy, NULL/precision, provenance, mapping, timestamps, idempotency, leases, coverage, backup และ rollback ตาม spec ส่วนการเก็บ YouTube และ UI เปรียบเทียบอยู่ในแผนถัดไป ไม่รวมการเปิด SaaS หรือเปลี่ยนธีม UI

## Execution status — 16 December 2026

Task 1–6 ผ่านบนสำเนา PostgreSQL จริง: 5,617 แถวตรงกัน, dry-run/crash-resume/repeat import และ Overview 7/30/90 ผ่านทั้งหมด ดูผลใน docs/runbooks/multiplatform-staging.md

Task 7 เชื่อม runtime เดิมแล้วในโหมด staging-legacy/staging-v2 ปิด admission และ drain worker เดิม, นำเข้า tail พร้อม revision history และ replay rollback ผ่านบน PostgreSQL จริงโดยใช้ provider จำลอง คง production default legacy และยังไม่เปิด writer/reader v2 ใน production

Task 8 ผ่าน backup/restore สอง schema และ context tests Backend tests 80/80 และ build ผ่าน ไม่มีการเปลี่ยน frontend หรือสัญญา endpoint จึงไม่รัน frontend build/lint ซ้ำ

ข้อกำหนด rollout ที่ยังเหลือ: ตรวจ provider/retention profile สำหรับ live API และ production, อนุมัติ production target/rollout แยกต่างหาก โหมด v2 ในงานนี้เปิดได้เฉพาะ verified local staging และยังไม่เพิ่ม YouTube


## Runtime follow-up validation — 16 December 2026

เชื่อม factory เข้ากับ SyncService และ syncRuntime เดิมแล้วโดย default legacy ไม่ query schema v2 เพิ่ม Staging modes ตรวจ local guard/workspace/provider/policy/scheduler-off ก่อนใช้ persistence ใหม่

PostgreSQL run runtime-cutover-20261216 port55436 ผ่าน legacy drain → tail reconciliation (inserted4/updated2/unchanged5615) → v2 runtime → v2 drain → rollback/replay → legacy admission restored พร้อม Overview7/30/90 parity, upstream requests0, production writes0 Backup/restore หลังซ้อมครบ25ตาราง รวม revision history ผ่าน

Backend regression suite92/92 และ build ผ่าน รวม crash-after-tail/handoff retry, rollback storage failure/atomic retry, provider binding และ recurring source fingerprints ไม่มี frontend หรือ API response contract เปลี่ยน จึงไม่รัน frontend build/lint ซ้ำ
