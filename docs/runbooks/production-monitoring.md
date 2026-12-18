# Production monitoring plan

Local staging now has an opt-in read-only monitoring endpoint and one-shot collector: [setup, signals and staging evidence](staging-monitoring.md). Production collection and alert delivery remain uninstalled; this does not approve rollout.

สถานะ: **แผน ยังไม่ได้ติดตั้ง collector, alert หรือ dashboard ใหม่** ใช้ประกอบ [rollout gates](production-rollout.md) ค่า threshold ด้านล่างเป็นข้อเสนอเริ่มต้น ต้องผ่าน staging fault drill/วัด baseline ก่อนอนุมัติใช้จริง

## แหล่งสัญญาณและช่องว่าง

| สัญญาณ | มีแล้ว | ต้องเพิ่มก่อน rollout |
|---|---|---|
| Liveness/DB connectivity | `/health` ส่ง status, DB time, scheduler mode | Readiness แยกที่ตรวจ release SHA, target identity, reader/writer mode และ policy availability; ห้ามถือ health 200 ว่าระบบข้อมูลถูกต้อง |
| Sync progress | `/api/sync/:username`, public sync_runs/state, v2 ingestion_runs/state | Collector ผูก workspace/account/provider; durable per-run progress ไม่พึ่ง cursor ล่าสุด 10 runs |
| Admission/lease | writer_ownership, state active run/expiry, safe error codes | Alarm เมื่อ ownership/lease ขัดกัน; maintenance-aware status และ events ของ pause/drain/switch |
| Upstream quota | Single-use live test ledger และ request_count | Shared production budget ก่อน dispatch ทุกช่องทาง/ทุก instance, numeric quota headers และ durable period accounting |
| Data correctness | Parity/Overview helpers และ tests บน staging | Production reader verification ที่รองรับข้อมูลใหม่ไม่ผ่าน legacy mappings, sample freshness/quality checks และ replay compatibility |
| Retention | Query expiry filters บาง adapter และ purge หลัง restore | Scheduled purge/metadata refresh, cache/export/backup controls พร้อมผลตรวจว่าไม่มี expired data ถูก serve |

`GET /api/sync` ไม่เรียก upstream แต่ใช้ database-backed rate limiter จึงไม่ใช่ DB read-only ทั้งหมด จำกัด polling ต่ำกว่าขีดจำกัด route ส่วน monitor SQL ควรใช้ role แบบ SELECT-only และ query timeout

## Threshold และการตอบสนอง

| เงื่อนไข | ระดับ/การกระทำ |
|---|---|
| DB/workspace/provider/release ไม่ตรง approved record | Critical: ปิด admission/dispatch และ hold rollout ทันที ไม่ส่ง API request |
| Legacy และ v2 มี valid active lease พร้อมกัน หรือ writer ที่ไม่ได้เป็น owner commit ได้ | Critical: freeze ทุก business writer, เก็บหลักฐาน run/lease และเข้าสู่ incident/rollback decision |
| Frozen dataset parity มี value/NULL/time/unit mismatch แม้ 1 แถว | Critical: ไม่สลับ reader/ownership; ถ้าเปิดแล้วให้ freeze และประเมิน replay |
| ข้อมูลใหม่ไม่อยู่ในขอบเขต replay ของ legacy เช่น BIGINT เกิน INT | Hold promotion/dispatch ตาม recovery policy; ประกาศว่า logical rollback ถูก block และใช้ decision owner เลือก forward repair ไม่ truncate |
| ข้อมูลหมดอายุถูก serve, cross-workspace access หรือ token/raw response รั่ว | Critical: หยุดเส้นทางที่กระทบ รักษาหลักฐานที่ไม่รั่วข้อมูล และจัดการสิทธิ์/incident แยกจาก data replay |
| Lease หมดอายุแล้ว run ยัง running เกิน 60 วินาที | Warning: ตรวจ worker/DB waits; reconcile ตาม protocol ห้ามปลด lease ของ worker ที่ยังมีสิทธิ์เพราะต้องการให้กราฟเขียว |
| Canary ไม่เป็น terminal ภายใน 10 นาที | Hold: หยุดรับ run ใหม่ ตรวจว่าติด DB/API/drain ที่ใด ไม่เพิ่ม canary ซ้อน |
| HTTP 401/403 | Pause upstream ครั้งแรก ตรวจ credentials/subscription โดยไม่พิมพ์ค่า secret; ไม่หมุน key หรือซื้อ plan โดยอัตโนมัติ |
| HTTP 429 หรือ remaining quota = 0 | หยุด dispatch ครั้งแรก เคารพ Retry-After/reset ตามรูปแบบ provider; ไม่ retry/fallback เพื่อหลบเพดาน |
| คำขอ upstream ล้มเหลวติดกัน 2 ครั้ง | Hold dispatch และตรวจบริการ; ไม่ rollback DB เพียงเพราะ upstream ล่ม |
| ใช้ approved quota ≥80% / ≥90% | Warning / hold งานไม่จำเป็นตามลำดับ; หาก quota เหลือไม่พอ run ที่อนุมัติทั้งหมดให้หยุดก่อนเริ่ม |
| Scheduled success ล่าช้ากว่า cadence + grace | Warning; ค่าเริ่มต้นโค้ด daily 00:05 Bangkok เสนอ age >26 ชม. warning, >30 ชม. critical เฉพาะเมื่อ daily scheduler ควรเปิด |
| Analytics read p95 >2 วินาที 5 นาที / >5 วินาที 10 นาที | Warning / hold promotion; ใช้เมื่อมีอย่างน้อย 20 samples และปรับตาม baseline ที่วัดจริงก่อน go |

เมื่อ scheduler ปิดตาม maintenance อย่าแจ้ง stale-data เหมือนงานผิดพลาด แต่ให้แสดง maintenance expiry และเตือนเมื่อเกิน window ที่อนุมัติ การมี HTTP 202 หมายถึงรับงาน ไม่ใช่ sync success

ข้อมูลย้อนหลังขาด, NULL growth หรือจำนวน tracked clips ไม่ครบทั้งหมดอาจเป็นข้อจำกัดที่มีอยู่แล้ว ใช้ coverage baseline เปรียบเทียบ ไม่สร้างค่าศูนย์เพื่อดับ alert และไม่รับรองว่า views/followers เป็น event totals รายวัน

## Read-only query templates

สำหรับ collector ในอนาคตเท่านั้น **ไม่ได้ execute ใน production ตอนจัดทำแผน** ใช้ prepared parameters `$1=workspace UUID`, `$2=account UUID` จาก approved release record ไม่รับจาก query string ของผู้ใช้ ตรวจ `to_regclass('analytics_v2.writer_ownership')` และ migration capability ก่อน query v2 หาก schema/permission ไม่พร้อมให้แจ้ง configuration blocked แทน healthy

### Ownership และ active leases

```sql
SELECT o.writer, o.provider, o.checkpoint->>'phase' AS phase,
       (l.active_run_id IS NOT NULL AND l.lease_expires_at > clock_timestamp()) AS legacy_active,
       (s.active_run_id IS NOT NULL AND s.lease_expires_at > clock_timestamp()) AS v2_active,
       s.active_run_id, s.lease_expires_at, s.last_success_at
FROM analytics_v2.platform_accounts a
JOIN analytics_v2.writer_ownership o ON o.workspace_id=a.workspace_id AND o.account_id=a.id
LEFT JOIN public.channel_sync_state l ON l.username=a.current_handle
LEFT JOIN analytics_v2.account_sync_state s
  ON s.workspace_id=a.workspace_id AND s.account_id=a.id AND s.provider=o.provider
WHERE a.workspace_id=$1 AND a.id=$2;
```

ไม่มีแถว = binding missing ไม่ใช่ idle ปกติ `paused/draining_legacy` อนุญาตเฉพาะ lease เดิมของ legacy; `paused/draining_v2` อนุญาตเฉพาะ lease เดิมของ v2 ห้ามทั้งสอง active พร้อมกัน

ต้องตรวจ active state ของ provider อื่นด้วย ไม่ใช่เฉพาะ provider ที่ ownership ชี้อยู่:

```sql
SELECT provider, active_run_id, lease_expires_at
FROM analytics_v2.account_sync_state
WHERE workspace_id=$1 AND account_id=$2 AND active_run_id IS NOT NULL
  AND lease_expires_at > clock_timestamp();
```

หากมี provider ที่ต่างจาก owner หรือมี valid v2 lease มากกว่าหนึ่งรายการ ให้ถือเป็น ownership conflict; owner=v2 แต่ state ของ provider นั้นหายไปเป็น configuration failure อย่าแปลง SQL NULL เป็น healthy โดยอัตโนมัติ

### Terminal outcomes และ request accounting

```sql
SELECT provider, status, count(*) AS runs,
       sum(request_count) AS requests_started,
       max(finished_at) AS last_finished_at
FROM analytics_v2.ingestion_runs
WHERE workspace_id=$1 AND account_id=$2
  AND mode<>'legacy_import'
  AND started_at >= clock_timestamp()-interval '24 hours'
GROUP BY provider,status;
```

`request_count` คือ runtime attempts ไม่ใช่ใบแจ้งหนี้/ยอด network dispatch ที่ยืนยันแล้ว ต้อง reconcile กับ production transport ledger และ provider headers ใช้ durable fields สำหรับ per-run pages/errors; cursor history ที่ถูก prune ไม่ควรถูกอ่านเป็นศูนย์

### Freshness และ expired observations

```sql
SELECT 'account' AS entity, max(fetched_at) AS latest_fetch,
       count(*) FILTER (WHERE expires_at <= clock_timestamp()) AS expired_rows
FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2
UNION ALL
SELECT 'publication', max(fetched_at),
       count(*) FILTER (WHERE expires_at <= clock_timestamp())
FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2;
```

Expired rows ที่รอ purge กับ expired rows ที่ถูก serve เป็นคนละเรื่อง: ตรวจทั้ง deletion lag และ API eligibility โดย query expiry filter มีผลแม้ worker ช้า ตรวจ metadata/cache/backup lifecycle แยกด้วย ตัวอย่างนี้ไม่ได้พิสูจน์ว่ารูป/metadata/backup ถูกลบครบ

## Collection / logging / alert delivery

- เสนอ health probe ทุก 60 วินาที, sync/lease collector ทุก 60 วินาทีระหว่าง rollout และทุก 5 นาทีหลัง steady state, data-quality check หลังทุก completed run
- Production role ให้สิทธิ์อ่านเฉพาะ schema/column ที่จำเป็นและไม่เห็น credentials; collector ต้องมี timeout, ทำงานซ้ำแล้วไม่เขียน analytics และมี heartbeat ของตัวเอง
- Log เฉพาะ release/run UUID, account/workspace identifier ภายใน, phase, safe error code, durations, row counts และ budget metadata ไม่ log API key/token, connection URL, response body, caption/avatar หรือ opaque cursor
- Critical ต้องมีผู้รับแจ้งชื่อจริงและ acknowledge ภายใน 5 นาที; warning ภายใน 30 นาทีระหว่าง window หากไม่มีการ acknowledge ให้ hold promotion โดยอัตโนมัติ ไม่สมมุติว่าระบบส่ง alert สำเร็จ
- ก่อน go ส่งเหตุจำลองจาก staging ไปยังช่องทางทดสอบที่ได้รับอนุญาตและให้ operator ยืนยันรับได้ จัดทำแผนนี้ไม่ได้ส่งข้อความหรือเชื่อมระบบแจ้งเตือนใด
- ไม่กำหนดเก็บ API Data/backup 7 หรือ 30 วันโดยเดา ใช้ retention ที่อนุมัติจริง Operational log retention ต้องไม่มีสำเนา API payload เพื่อหลบข้อกำหนด

## Fault drill ที่ต้องผ่าน

จำลอง wrong target/provider, dual lease, old-worker return, API 401/429, storage failure หลังบันทึกแต่ก่อน checkpoint, collector หยุดทำงาน, expired data filter/purge และ stale reader Operator ต้องเห็น signal ที่คาดไว้และเลือก hold/rollback ถูกต้องก่อน G5 ผ่าน ไม่ก่อเหตุเหล่านี้กับ production เพื่อทดสอบ alarm

## Staged operational evidence, 18 December 2026

[Shared quota, durable progress and retention](operational-state.md) now provide a reservation ledger, per-run processing evidence and retention completion checkpoint. No collector, alert destination or production schedule was enabled. Use reservation units rather than logical request starts for quota monitoring; expired/unknown run evidence remains unknown.
