# Production Rollout Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ปิดช่องว่าง production ของ TikTok v2 ให้ผ่าน rollout/monitoring/rollback gates โดยพัฒนาและซ้อมบน staging ก่อนขออนุมัติ production

**Architecture:** คง legacy default และ local staging guard เดิม เพิ่ม production target context ที่แยกชัด, reader/writer binding, durable operational state และ approved release artifact ทั้งหมด fail closed จน policy/target/permissions ผ่าน

**Tech Stack:** Node.js 22, TypeScript, PostgreSQL/pg, Express, node:test/PGlite, PM2 และ GitHub Actions เดิม

**Spec:** `docs/runbooks/production-rollout.md`, `docs/runbooks/production-monitoring.md`, `docs/runbooks/production-rollback.md`

**Status:** reader/runtime/frontend ผ่าน local staging แล้ว และทำ Task 1 verifier/policy/release-decision foundation พร้อม offline preflight ตาม [ผลตรวจและข้อจำกัด](../../runbooks/production-preflight.md) แล้ว ยังไม่มี production connector/runtime, artifact deployment หรือการอนุมัติ rollout

## Global constraints

- ไม่ deploy, trigger workflow, เปลี่ยน GitHub settings, เรียก live API เพิ่ม หรือแตะ production จนได้รับอนุมัติรอบ execution ที่เกี่ยวข้อง
- ไม่เพิ่ม YouTube, ไม่ผ่อน guard local stage ให้ยอมรับ production และไม่แก้ applied migration
- ไม่คัดลอก `retention_days=1`/ephemeral policy ไปใช้เป็นสิทธิ์ production ต้องมีข้อสรุป provider/subscription-specific ก่อนเปิด durable storage
- Legacy default ต้องทำงานโดยไม่ query v2 เพิ่ม; unknown writer/reader mode/target/provider ปฏิเสธก่อน request/write
- ใหม่ทุกอย่างทดสอบใน temporary database/staging ด้วย fake transports ก่อน live budget ที่อนุมัติใหม่ ห้าม reset ledger live test เดิม
- รักษาไฟล์ติดตั้งผู้ใช้ใน `.github/agents`, `.github/hooks`, `.github/skills`; secrets/payload/evidence ที่มีข้อมูลส่วนตัวไม่เข้า Git

## Interface map ที่เสนอสำหรับ implementation

ชื่อด้านล่างคือของที่จะสร้าง ไม่ใช่ API ที่พร้อมใช้อยู่แล้ว:

```ts
type VerifiedProductionContext = {
  kind: 'production'; releaseSha: string; databaseIdentity: string;
  query: DatabaseQuery; transaction: Database['transaction'];
};
type ReleaseDecision = { ready: boolean; blockedBy: string[] };
type ReleaseEvidence = {
  policyApproved: boolean; productionTargetApproved: boolean; readerReady: boolean;
  artifactAndMigrationsReady: boolean; monitoringAndQuotaReady: boolean;
  rollbackCompatible: boolean;
};
type ProductionAccountBinding = {
  workspaceId: string; accountId: string; providerId: 'tiktok_rapidapi';
  policyVersion: string; accessBasis: string;
};
type RunProgress = {
  runId: string; pagesProcessed: number; sweepCompleted: boolean;
  errorCode: string | null; errorMessage: string | null;
};
```

`DatabaseQuery`/`Database` ใช้ type import จาก `backend/src/config/db.ts` Context ต้องสร้างจาก verifier ฝั่ง server ที่ตรวจ approved instance/TLS/DB identity, migration set และ release record ไม่รับ raw target หรือ workspace จาก request client และไม่ถือว่า database name `postgres` เพียงอย่างเดียวระบุ Supabase instance ได้

## Task 1 — Policy / target / release decision

**Files:** สร้าง `backend/src/ops/productionContext.ts`, `releaseDecision.ts`, `backend/tests/production-context.test.ts`; แก้ `productionPreflight.ts`, `services/productionConfig.ts`

**Produces:** `verifyProductionContext(config, connect) => Promise<VerifiedProductionContext>` และ `evaluateReleaseGates(evidence: Partial<ReleaseEvidence>) => ReleaseDecision` ใช้ target/approved evidence จาก operator config ฝั่ง server พร้อม injectable connection verifier สำหรับ tests `config` ต้องมี expected instance identity, TLS requirement, release SHA, binding และ approved migration/policy record; `connect` คืน database กับ observed identity/TLS/migration evidence สำหรับตรวจเทียบก่อนสร้าง context

- [x] เขียน failing tests: unknown/absent target identity, staging host ใน production context, workspace/provider/policy ไม่ตรง, policy ไม่มี allowed operation, release SHA/checksum ไม่ตรง ต้องได้ ready=false/ปฏิเสธโดยไม่มี write/upstream call
- [x] Implement verifier core (injected connector only) ที่ตรวจ host/TLS และ instance identity ตาม approved record บน connection เดียว/transaction context; staging verifier เดิมไม่เปลี่ยน
- [x] เพิ่ม policy evidence fields สำหรับ retention/history/derived operations/backup lifecycle โดยไม่เดาสิทธิ์จากการมี API key; empty evidence เป็น blocked
- [x] Run `node backend/node_modules/tsx/dist/cli.mjs --test backend/tests/production-context.test.ts` ให้ผ่าน; commit เฉพาะ context/preflight และ tests

ตัวอย่าง assertion ของ pure gate:

```ts
const approvedEvidence: ReleaseEvidence = {
  policyApproved: true, productionTargetApproved: true, readerReady: true,
  artifactAndMigrationsReady: true, monitoringAndQuotaReady: true,
  rollbackCompatible: true,
};
assert.deepEqual(evaluateReleaseGates({ ...approvedEvidence, policyApproved: false }),
  { ready: false, blockedBy: ['POLICY_NOT_APPROVED'] });
```

กำหนด codes ตาม gate order: `POLICY_NOT_APPROVED`, `TARGET_NOT_APPROVED`, `READER_NOT_READY`, `RELEASE_NOT_READY`, `MONITORING_NOT_READY`, `ROLLBACK_NOT_READY` Field ที่ขาดหรือไม่ใช่ true ต้อง blocked จึงทดสอบ empty object ว่าได้ทั้งหก codes ด้วย

## Task 2 — Artifact / migration / deployment safety

**Files:** แก้ `backend/src/staging.ts`, `productionPreflight.ts`, `.github/workflows/deploy-backend.yml`; สร้าง `.github/scripts/verify-release-manifest.cjs`, `backend/tests/production-migration.test.ts`

**Consumes:** release decision/context จาก Task 1

- [ ] เขียน PGlite failing test ที่ existing ledger มี migration เก่า แล้ว apply เพิ่มหนึ่งไฟล์: business rows ไม่เปลี่ยน, ledger เพิ่มเฉพาะ version/checksum ที่คาดไว้; altered checksum หรือ business-row mutation ต้อง rollback
- [ ] แก้ inventory verification ให้แยก expected ledger delta จาก immutable business data; rate-limit/control tables ที่มีการเปลี่ยนตามคาดต้องมีขอบเขต/หลักฐาน ไม่ exclude business tables เพื่อให้ผ่าน
- [ ] แยก build artifact ตาม SHA/digest จาก working directory ที่ให้บริการ และเก็บ previous artifact พร้อม manifest; preflight failure ต้องไม่เปลี่ยน current release pointer หรือทำ PM2 restart
- [ ] ออกแบบ production environment approval/serialized deployment โดยไม่แก้ remote settings ใน tests; workflow ต้อง deploy เฉพาะ SHA ที่ checks ผ่านและ approved record เดียวกัน
- [ ] ทดสอบ script ด้วย fixture manifests ต่าง SHA/digest/migration lists ให้ exit nonzero; ฝั่ง workflow ทดสอบ configuration ใน branch/staging ตามขอบเขตที่อนุมัติ แล้ว commit

ตัวอย่าง expected migration result:

```ts
assert.equal(report.businessDataUnchanged, true);
assert.deepEqual(report.ledgerAdded.map(row => row.version), approvedNewVersions);
const candidate = {
  sha: 'c'.repeat(40), artifactSha256: 'a'.repeat(64),
  migrations: [{ version: 'unit-fixture.sql', checksum: 'd'.repeat(64) }],
};
await assert.rejects(verifyReleaseManifest(candidate, {
  sha: candidate.sha, artifactSha256: 'b'.repeat(64), migrations: candidate.migrations,
}));
```

`report` เป็นผลใหม่ของ migration verification ที่ต้องกำหนด type ใน task นี้ ส่วน `verifyReleaseManifest(candidate, observed): Promise<void>` คือ export ใหม่จาก script รับ manifest shape เดียวกันสองตัว เปรียบเทียบ SHA/digest/ordered migration checksums และ reject เมื่อไม่ตรง เพื่อให้ tests เรียกได้โดยไม่ deploy Hashes ในตัวอย่างเป็น unit fixtures ไม่ใช่ production record

## Task 3 — Production runtime, admission และ all-writer coverage

**Files:** แก้ `services/syncRuntime.ts`, `multiplatform/runtimeFactory.ts`, `services/syncStore.ts`, `services/scheduler.ts`, `services/imageProxy.ts`; สร้าง `backend/src/ops/productionRuntime.ts`, `backend/tests/production-runtime.test.ts`

**Consumes:** VerifiedProductionContext + ProductionAccountBinding จาก Task 1

- [ ] เพิ่ม tests ที่ legacy default ไม่เปิด v2 connection, production context ผิดถูกกันก่อน provider และ mode ใหม่ไม่รับ query/workspace จาก client
- [ ] สร้าง `createProductionRuntime(context,binding,provider,config)` ใช้ fencing/lease protocol ที่ซ้อมแล้ว โดยไม่ reuse `stage_only` marker และไม่ข้าม local guard
- [ ] แยก admission pause, existing-worker drain, scheduler authority และ all-writer inventory รวม GET track/backfill/cron, image refresh และ admin path ให้ครอบคลุม source business writes
- [ ] Image metadata refresh ต้องใช้ active writer/provider/policy หรือถูกปิดระหว่าง maintenance; ไม่ fallback ไป direct TikWM เพื่อหลบ budget/สิทธิ์ ต้องทดสอบโดย spy ว่า writer ที่ไม่ได้เป็น owner ไม่มี metadata UPDATE
- [ ] ทดสอบหลาย connection/worker: pause กันใหม่แต่เดิม drain ได้, old worker หลังหมด lease เขียนไม่ได้, provider สองตัวไม่แย่ง account, startup/restart ไม่เกิด catch-up เมื่อ scheduler off
- [ ] Run targeted runtime/router/scheduler/image tests ด้วย fake clients และ build; commit เมื่อผ่าน

## Task 4 — Durable run progress, shared quota และ retention

**Files:** สร้าง additive migration ใหม่เมื่อเริ่มงาน, `backend/src/ops/productionBudget.ts`, `retentionWorker.ts`; แก้ `tiktokWriter.ts`, `v2SyncStore.ts`, `backup.ts`; tests ใหม่ `production-budget.test.ts`, `production-retention.test.ts`, `run-progress.test.ts`

**Produces:** durable RunProgress ใน ingestion-run storage, production reservation ledger และ purge result ที่ collector อ่านได้

- [ ] เขียน tests มากกว่า 10 runs แล้วอ่าน audit/replay progress ของ run เก่าสุดต้องได้ค่าจริง ไม่เป็นศูนย์เพราะ cursor ถูก prune
- [ ] เพิ่ม schema migration สำหรับ durable per-run pages/sweep/error fields พร้อม backfill เฉพาะค่าที่มีหลักฐาน ค่าที่กู้ไม่ได้ต้อง unknown และมี compatibility decision ไม่เดา
- [ ] สร้าง shared reservation ก่อน HTTP dispatch แบบ atomic ข้าม instance ครอบคลุม retry/redirect/fallback ทุกเส้นทาง; tests concurrent cap, process crash หลัง reserve, 429/Retry-After seconds/date, zero/unknown quota และ redaction
- [ ] บังคับ policy expiry ทุก reader/cache/export, รัน bounded purge worker ตาม retention ที่อนุมัติ และ purge หลัง restore ก่อน serve ทดสอบ worker หยุดแล้ว reader ยังกัน expired data ได้
- [ ] ทดสอบ backup expiration/disposal และ FK/revision cleanup บนสำเนา ห้ามอ้าง aggregate/anonymisation เป็นเหตุเก็บ API payload เกินสิทธิ์
- [ ] Run targeted tests/full backend suite/build และ commit โดยไม่มี production operation

## Task 5 — Serving reader และ data-aware rollback สำหรับ production

**Files:** สร้าง `backend/src/ops/productionReader.ts`, `productionCutover.ts`; แก้ analytics routes, production runtime/config และ frontend DTO เฉพาะเมื่อสัญญาเปลี่ยน; tests `production-reader.test.ts`, `production-cutover.test.ts`

**Consumes:** verified context/binding, durable progress/quota/policy จาก Tasks 1–4

- [x] Reader tests (local staging): publication ใหม่จาก v2 ที่ไม่มี legacy mapping ต้องปรากฏ, UUID ไม่ปลอมเป็น legacy ID, BIGINT เกิน JS safe integer ไม่เสีย precision, NULL/expiry/workspace policy ถูกต้อง
- [ ] Implement reader mode ที่ server เลือกและ compatible release ทั้งสองโหมดก่อนสลับ ownership; ห้ามใช้ imported parity adapter เป็น production reader โดยตรง
- [ ] เพิ่ม pure `checkLegacyReplayCompatibility(dataset)` ที่คืน ReleaseDecision; tests INT overflow/required NULL/duration เศษมิลลิวินาที/ID ยาว/ambiguous identity/expired data ต้อง blocked
- [ ] สร้าง production orchestration ที่ freeze→drain→tail→parity→writer+reader transition และ rollback freeze→drain→replay→parity→legacy โดยใช้ context ที่ Task 1 ออกให้ ไม่รับ stage marker แทน
- [ ] ทดสอบ failure หลัง tail ก่อน switch, กลาง replay, explicit null cursor, multiple same-day profiles, new/updated clips, repeat replay และ shared sequences ขณะมี account อื่น ตรวจ alignment ไม่ลด sequence หรือชน concurrent allocation
- [ ] ซ้อมเต็ม flow บน restored latest snapshot ที่ policy อนุญาต; บันทึก RTO จริงและผล parity ก่อน/หลัง หากเปลี่ยน frontend contract ให้รัน frontend lint/build เพิ่ม แล้ว commit

## Task 6 — Monitoring / operator drill และ release package

**Files:** สร้าง `backend/src/ops/readiness.ts`, `monitoring.ts`, `backend/tests/production-monitoring.test.ts`; แก้ health/readiness wiring และ runbooks สามฉบับ

- [ ] Readiness ต้อง fail เมื่อ target/SHA/reader/writer/policy ไม่ตรง แม้ `SELECT NOW()` สำเร็จ Metrics route/collector ไม่เปิด DB หรือ token ให้สาธารณะ
- [ ] แปลง query/threshold ใน monitoring runbook เป็น typed checks; fake-clock tests สำหรับ maintenance, daily cadence, lease expiry, dual writer, stale data, 429 และ collector heartbeat loss
- [ ] ติดตั้งใน staging และทดสอบ notification ไปเฉพาะช่องทางทดสอบที่ผู้ใช้อนุญาติ พร้อม acknowledgement จาก operator ก่อนถือว่าพร้อม alert ไม่ส่งข้อความจริงจากการรัน unit tests
- [ ] สร้าง release package ที่มี SHA/artifact/migration hashes, approved policy/target/budget, replay capability, restore/parity/RTO reports และรายชื่อ operator/ผู้ตัดสินใจจริง
- [ ] Self-review ทุก Go gate, full tests/build และ staging drill ผ่าน แล้วส่งแพ็กเกจให้ผู้ใช้พิจารณาอนุมัติ production แยก **ไม่ trigger deploy เมื่อจบ task นี้**

## Dependency / completion

Task 1 → Tasks 2–4 → Task 5 → Task 6 ทุก gate ต้องมี evidence ไม่ใช่เพียง test counts การทำแผนนี้เสร็จไม่ได้แปลว่างาน implementation ด้านบนเสร็จ

## Self-review ของเอกสาร

ครอบคลุมสามคำขอ: rollout phases/gates อยู่ใน production-rollout, signals/threshold/operator response อยู่ใน production-monitoring, data/artifact recovery อยู่ใน production-rollback แยก existing helpers ออกจาก proposed production code, ไม่มี runnable production write command และไม่มีการขอ deploy/DB change ในรอบวางแผน
