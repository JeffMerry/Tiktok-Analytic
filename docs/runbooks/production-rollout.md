# Production rollout: TikTok v2

สถานะวันที่ 16 ธันวาคม 2026: **NO-GO สำหรับ production v2** reader/runtime/frontend staging และ [preflight foundation](production-preflight.md) ผ่านการทดสอบแล้ว แต่ยังไม่มี production connector/HTTP activation หรือการอนุมัติ rollout; รอบ 17 ธันวาคมเพิ่ม [writer/runtime core และ admission safeguards](production-runtime-core.md) แบบ server-only ทดสอบด้วย fake transport และ staging เท่านั้น ไม่มีการ deploy, เรียก workflow, เปลี่ยน production environment หรืออ่าน/เขียนฐาน production

## หลักฐานที่มี

- Migration สำเนา 5,617 แถว, import ซ้ำ, crash/resume และ Overview 7/30/90 ผ่านบน local PostgreSQL
- Runtime `staging-legacy` → drain → tail import → `staging-v2` → rollback ผ่าน รวม failure/retry
- Live functional test: 3 requests, HTTP 200 ทั้งหมด, 63 คลิป/2 หน้า ค่าตรงกับแถวที่บันทึกและ cursor; ลบ cluster ชั่วคราวหลังตรวจ
- รอบก่อน backend tests 172/172 และ build ผ่าน รวม offline gates และ preflight แบบ read-only บนสำเนา PostgreSQL staging; รอบ release safeguards ดูหลักฐานใน [release artifacts](release-artifacts.md)
- ดู [หลักฐาน staging](multiplatform-staging.md) และ [ขอบเขต policy review](rapidapi-live-policy-review.md) หลักฐานเหล่านี้ไม่เท่ากับสิทธิ์เก็บข้อมูล production หรือการรับรอง runtime production

## Go / No-Go gates

ทุก gate ต้องมีหลักฐานใน release record ก่อนเปิด change window การผ่าน gate หนึ่งไม่ยกเว้น gate อื่น

หากสิทธิ์ที่ provider ยืนยันไม่รองรับประวัติ 90 วันหรือ derived metrics ที่แอปใช้ ต้องตัดสินขอบเขตผลิตภัณฑ์และปรับ UI/API ให้ตรงก่อน G1/G3 ผ่าน ไม่รับปากผลเดิมด้วยการประมาณ/เติมศูนย์ และไม่เก็บข้อมูลเกินสิทธิ์เพียงเพื่อรักษาฟีเจอร์

| Gate | สถานะจากการตรวจโค้ด | หลักฐานที่ต้องมีเพื่อผ่าน |
|---|---|---|
| G1 สิทธิ์และ retention | BLOCKED | ข้อตกลง provider/แพ็กเกจที่ครอบคลุม historical storage, derived analytics, display, อายุเก็บและ backup; feature ที่ใช้ต้องไม่เกินสิทธิ์ |
| G2 Production target/runtime/fences | BLOCKED | Runtime/target guard สำหรับ production ที่ review แล้ว, workspace/account/provider binding, admission control ครอบคลุม writer ทุกทาง |
| G3 Reader และข้อมูลย้อนหลัง | BLOCKED | Reader production ไม่พึ่ง legacy mappings สำหรับข้อมูลใหม่, routes/DTO รองรับ UUID/BIGINT/NULL และไม่มีช่วงเว็บอ่าน legacy ที่หยุดอัปเดต |
| G4 Migration/deployment | BLOCKED | Artifact ตาม immutable SHA, migration verification รับเฉพาะ ledger delta ที่คาดไว้, restore rehearsal และ production approval gate |
| G5 Monitoring/quota/retention | BLOCKED | Collector/alerts ที่ติดตั้งและทดสอบแล้ว, quota ครอบคลุมทุก egress, retention worker/cache/backup lifecycle และ operator ตอบสนองจริง |
| G6 Rollback representability | BLOCKED | Replay ล่าสุดผ่านกับข้อมูลที่จะใช้จริง, legacy รับชนิด/ขนาดข้อมูลได้, RTO ซ้อมผ่าน และผู้ตัดสินใจระบุชื่อแล้ว |

ข้อจำกัดที่ตรวจพบโดยตรง:

1. Environment runtime มีเพียง `legacy`, `staging-legacy`, `staging-v2`; [production runtime core](production-runtime-core.md) ต้องมี explicit writer approval/connector/reservation จาก server และยังไม่เปิดผ่าน environment/HTTP โหมด staging ยังคงบังคับ local identity และ scheduler off **ห้ามใช้ staging flag ชี้ production**
2. `runtimeCutover.ts`/`replayStagedAccount` ใช้ checkpoint `stage_only`; ยังไม่มี production command ที่ได้รับอนุมัติ
3. มี reader v2 ที่อ่าน UUID โดยตรงและ shared data runtime บน local staging แล้ว ดู [staged serving reader](staged-serving-reader.md) แต่ production/default frontend ยังใช้ public DTO เดิม ต้องทดสอบ frontend กับ exact counters และอนุมัติ production context ก่อนสลับ
4. `imageProxy.ts` refresh cover/avatar ผ่าน `www.tikwm.com/api` และ UPDATE legacy metadata ได้จาก GET จึงต้องรวมใน inventory ของ writer/egress และ policy review ไม่ถือว่า RapidAPI request ledger ครอบคลุมเส้นทางนี้
5. `/health` รายงาน database connectivity, scheduler/data mode และ release SHA เมื่อมีค่าที่ถูกต้องจาก launcher แต่ยังไม่พิสูจน์ writer ownership หรือ freshness
6. Workflow เปลี่ยนเป็น manual, exact-SHA artifact และ production environment gate แล้ว แต่ยังไม่ได้ตั้ง reviewer/settings หรือ bootstrap server จริง ดู [release artifacts](release-artifacts.md)
7. แก้ migration verification ให้ยอมรับเฉพาะ ledger delta และตารางว่างตามรายการอนุมัติแล้ว ซ้อมบน PostgreSQL สำเนาผ่าน แต่เป็น schema-only path ที่แคบ ไม่ครอบคลุม initial v2 foundation ที่สร้าง functions; production entry point/identity permissions ยังไม่ได้ทดสอบกับฐานจริง
8. Per-run pages/sweeps/errors ของ v2 ยังอยู่ใน cursor ที่เก็บล่าสุด 10 runs ต้องมี durable progress ก่อนรับปาก audit/replay ประวัติยาว ห้ามแทนข้อมูลที่ไม่ทราบด้วยศูนย์

งานที่ต้อง implement เพื่อผ่าน gates อยู่ใน [readiness implementation plan](../superpowers/plans/2026-12-16-production-rollout-readiness.md) ทำเฉพาะ reader/runtime core บน staging ในรอบถัดจากเอกสารนี้ ส่วน production gates อื่นยังไม่ผ่าน

## Release record ที่ต้องจัดเตรียม

เก็บ metadata ของ release ไว้ในพื้นที่ operator ที่จำกัดสิทธิ์ ไม่ใส่ credentials/API payload ลง Git:

- ระบุชื่อจริงของ release operator, ผู้ตรวจข้อมูล และผู้มีอำนาจตัดสิน rollback; กรณีทีมคนเดียวให้ระบุว่าเป็นคนเดียวกันและใช้ evidence checklist เดิม
- Candidate SHA, artifact digest, previous working SHA/artifact และผล CI ของ SHA นั้น
- Approved database instance identity, workspace/account UUID, provider, immutable policy version และ approved operations
- Migration filenames/checksums, backup hash/time, restore report, parity report และ data coverage ที่ยอมรับ
- ค่า runtime/reader/scheduler ก่อน–หลัง, ช่องทาง scheduler เพียงช่องทางเดียว, รายการ admission paths รวม GET compatibility/image refresh
- Provider quota snapshot พร้อมเวลาที่อ่าน, budget ของ canary/งานปกติ/rollback, retention และ backup disposal deadline
- เวลาเริ่ม–สิ้นสุด window, alert destination/operator acknowledgement, RTO ที่ซ้อมได้, rollback compatibility verdict

ไม่มีข้อมูลรายการใดรายการหนึ่ง = ไม่เปิด window ไม่เดา identity หรือใช้ UUID จาก local staging แทน production

## ลำดับ rollout หลัง gates ผ่านและได้รับอนุมัติแยก

ลำดับต่อไปนี้เป็นขั้นปฏิบัติ **ในอนาคต** ไม่มี production-v2 CLI พร้อมให้คัดลอกไปรันในตอนนี้

| Phase | การกระทำ | เงื่อนไขออกจาก phase / ถ้าไม่ผ่าน |
|---|---|---|
| P0 Release hold | Hold deployment lane; เลือก SHA ที่ทดสอบและ artifact ก่อนหน้า; ยืนยันไม่มี rollout ซ้อน | SHA/approval/ผู้รับผิดชอบครบ ไม่ merge/push `main` จนกว่าจะอนุมัติ lane |
| P1 Freeze old writes | ปิด admission ทุกช่องทาง, scheduler ทั้ง internal/external และ metadata refresh; รอ worker/lease หรือ reconcile งานที่ขาดตอน | ไม่มี business writes เพิ่มหลัง freeze baseline; ยังให้ analytics/status ที่ควบคุมได้อ่านได้ |
| P2 Backup + additive migration | สำรองทั้ง public/v2/ledger/sequences ภายใต้ snapshot ที่กำหนด, restore พิสูจน์, apply เฉพาะ migration ที่อนุมัติ | Original business data unchanged; ledger delta/checksums ตรง; ถ้า transaction fail คง legacy และหยุด window |
| P3 Compatibility release | Deploy immutable artifact ที่มี production guard/fences และ reader สองโหมด โดยยัง legacy/paused, scheduler off | Health/readiness ระบุ target/SHA/modes ตรง; ห้าม startup catch-up แอบเรียก API |
| P4 Final import | Import baseline หากยังไม่มี แล้ว reconcile tail หลัง drain; เก็บ source instance/high-water/cursor/checkpoint | ตรวจค่ารายแถว, UUID mapping, NULL/status/expiry และ Overview 7/30/90; mismatch ใด ๆ = hold |
| P5 One-account handoff | สลับ ownership ของ `jjayallday` เท่านั้น และสลับ serving reader ให้สอดคล้อง ก่อนเปิด admission | ไม่มี writer ซ้อน; ข้อมูลใหม่จาก v2 เห็นผ่าน reader จริง ไม่อาศัย rollback เพื่อสร้าง legacy mappings |
| P6 Manual canary | Scheduler ยัง off; live run ภายใต้ budget ใหม่ที่ได้รับอนุมัติ, ไม่มี backfill กว้าง/automatic retry | Sync terminal success, values/cursor/freshness ถูกต้อง, quota พอ, alerts รับเหตุทดสอบได้; failure ใช้ decision matrix |
| P7 Scheduled observation | เปิด scheduler ช่องทางเดียวตาม config ที่อนุมัติ ดูสองรอบที่ควรสำเร็จและอย่างน้อย 24 ชม. | ไม่มี critical alerts, quota/retention/reader ถูกต้อง; ระยะสังเกต operational ไม่ใช่สิทธิ์เก็บ API Data นานขึ้น |
| P8 Close window | บันทึกผู้อนุมัติ ผล telemetry, backup disposal deadline และ rollback support window | คง legacy schema/ข้อมูลที่นโยบายอนุญาตไว้ในรอบนี้ ไม่ drop ตารางหรือเพิ่ม YouTube |

P5–P7 ต้องมี [monitoring](production-monitoring.md) และ [rollback](production-rollback.md) พร้อมใช้จริง การ rollback release ต้องตรวจ artifact เช่นเดียวกับ forward release

## Stop / hold / rollback

- Target/workspace/provider ไม่ตรง, writer ซ้อน, committed value mismatch, มี expired data ถูก serve หรือมี secret รั่ว: freeze ทันทีและประกาศ incident ห้าม run ซ้ำเพื่อหวังให้ผ่าน
- 401/403/429 หรือ upstream outage อย่างเดียว: หยุด upstream และรักษาข้อมูลก่อน การสลับกลับ legacy อาจเจอ provider/credential เดียวกัน จึงไม่ใช่เหตุให้ rollback อัตโนมัติ
- ถ้าข้อมูล/reader ภายในผิดและ replay ยังพิสูจน์ได้: ใช้ rollback แบบ data-aware ก่อนเปิด legacy
- ถ้า replay ไม่ผ่านหรือข้อมูลเกินข้อจำกัด legacy: คง paused, เก็บ v2 data ตาม policy, ตรวจ forward repair ห้ามเปิด legacy ด้วยข้อมูลบางส่วน

## ขอบเขตรอบจัดทำแผนนี้

สร้างเอกสารและตรวจ source/workflow แบบ local เท่านั้น ไม่ได้เปิด monitoring, ตั้ง alert, เปลี่ยน GitHub settings, จอง window, เรียก API, อ่าน health ของระบบจริง, backup/migrate หรือแก้ production เอกสารนี้จึงไม่ใช่ใบอนุญาต deploy
