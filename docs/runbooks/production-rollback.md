# Production rollback plan: TikTok v2

Local serving integration and read-only rollback drill: [18 December staging evidence and constraints](staged-serving-rollback.md). This does not enable a production rollback command.

สถานะ: **แผน ยังไม่ใช่ production command** ปัจจุบันมีเฉพาะ staging helpers ที่บังคับ local target/`stage_only` เอกสารนี้ไม่อนุญาตให้ข้าม guard หรือเปลี่ยน checkpoint เพื่อสั่ง production

ใช้กับ [rollout](production-rollout.md) และ [monitoring](production-monitoring.md) ต้องเตรียม production orchestration ตาม [implementation plan](../superpowers/plans/2026-12-16-production-rollout-readiness.md) และซ้อมบนสำเนาก่อน

## เป้าหมายและขอบเขต recovery

- เสนอ logical rollback RTO ไม่เกิน 30 นาที นับจากประกาศ rollback จน legacy reader/worker ตรวจผ่านและเปิด admission ได้ ต้องวัดกับสำเนาขนาดล่าสุดก่อน go ไม่ใช่ SLA ที่พิสูจน์แล้ว
- เป้าหมายไม่สูญเสีย **committed measurements ที่อยู่ใน replay-supported shape** และเก็บประวัติ v2 ตาม retention ที่อนุมัติไว้ ไม่รับประกันการกู้ event ที่ไม่เคย fetch จาก TikTok
- Legacy profile มีหนึ่งแถวต่อวัน จึง replay snapshot ล่าสุดของวัน Bangkok; intraday history/metric quality ของ v2 ไม่อาจแทนทั้งหมดใน legacy ต้องรักษาต้นฉบับ v2 ที่ยังมีสิทธิ์เก็บ ไม่อ้าง public/v2 เท่ากันทุกรายการ
- Physical backup restore เป็นทางเลือกสุดท้าย มี RPO ของตัวเองตามเวลา backup และ roll-forward ที่พิสูจน์ได้ ไม่เท่ากับ logical rollback ที่ replay ข้อมูลใหม่

## เตรียมก่อนสลับครั้งแรก

- Previous working artifact/SHA/config ถูกระบุจาก deployment จริง ห้ามใช้ local HEAD เดาว่าเป็น revision ที่ production ใช้อยู่
- Source instance, workspace/account/provider/policy, migration checksums, freeze high-water/cursor และ reader/writer modes ถูกบันทึกไว้โดยไม่มี secrets
- Backup ของทั้ง public/v2/ledger/sequences ตรวจ hash และ restore แล้ว; กำหนดวันลบตามสิทธิ์จริง ไม่เก็บ payload ถาวรเพื่อรองรับ rollback
- Inventory ทุก writer รวม scheduler, manual POST/GET compatibility, old workers, image metadata refresh และ admin jobs พร้อมวิธีปิด admission
- Replay capability check ผ่าน: required profile counts ไม่เป็น NULL, ตัวนับที่ลง legacy INT ไม่เกิน 2,147,483,647, duration_ms แปลงเป็น integer seconds ได้ตรง, ID/handle/display name อยู่ในความยาว legacy และ identity mapping ไม่กำกวม
- ทุก field ที่ legacy แทนไม่ได้มีผลตัดสินเป็น blocked ไม่ truncate, overflow, clamp หรือแทนด้วยศูนย์ รวมถึง progress/audit ที่ไม่มีข้อมูลจริง
- Monitor/decision owner/operator พร้อมรับเหตุ; ซ้อมกลาง failure และ replay ซ้ำโดยไม่เพิ่มข้อมูล พร้อมบันทึก RTO

## เลือกชนิด rollback

| จุดที่หยุด | วิธีคืนระบบ |
|---|---|
| ก่อน migration commit | ให้ transaction rollback แล้วตรวจ source/ledger คงเดิม; คง artifact/reader legacy ไม่เริ่มงานใหม่ระหว่างตรวจ |
| Migration additive ผ่าน แต่ยังไม่มี v2 business write | หยุด candidate, กลับ previous compatible artifact/config หลังตรวจ target และ legacy data; ไม่ต้องลบ v2 schema |
| มี v2 business write แล้ว | ต้อง logical replay + parity + reader/config switch ตามลำดับด้านล่าง Code-only revert ไม่พอ |
| มีข้อมูลที่ legacy แทนไม่ได้ / replay ไม่ผ่าน | คง paused และเก็บ v2 ที่ policy อนุญาต เลือก forward repair หรือ recovery ที่อนุมัติ; ห้ามเปิด legacy แบบข้อมูลบางส่วน |
| Database corruption/สูญหาย | ประกาศ incident, แยกการกู้ฐานจาก artifact rollback, restore เป็นฐานใหม่และประเมินข้อมูลหลัง backup ที่กู้กลับไม่ได้ก่อนอนุมัติสลับ |

401/403/429 หรือ provider ล่มอย่างเดียวควร pause upstream ก่อน เปลี่ยน writer ไม่ได้แก้สิทธิ์/โควตาของ provider เดิมโดยอัตโนมัติ

## Logical replay protocol ในอนาคต

1. **ประกาศและ freeze** — ปิด admission ทั้ง v2 และ legacy ใหม่, scheduler, auto retry และ metadata refresh เก็บ safe run IDs/reason/เวลา อย่าเปลี่ยน reader ไปยัง public ที่ stale ทันที
2. **Drain** — งานที่ถือ lease เดิมและยังมีสิทธิ์ทำจนจบได้; ใหม่ถูกกันไว้ ใช้ DB clock ตรวจ lease ถ้ายัง active เกิน window ให้ hold/incident ไม่ปลดสิทธิ์โดยเดา
3. **Verify target/checkpoint** — ตรวจ approved production identity, release, account/provider, source mapping, checkpoint และ replay compatibility อีกครั้งก่อนเขียน ถ้าไม่ตรงหยุดโดยไม่ทำ partial replay
4. **Replay atomic data** — เก็บ snapshot/revision ที่ถูกแทน, refresh metadata, replay publications/observations ใหม่แบบ idempotent และ latest profile ต่อวัน จับคู่ legacy IDs อย่างคงที่
5. **Restore operational state** — คืน cursor รวม explicit `null`, cooldown, last success/daily dedup และ run audit ที่มีค่าจริง Sequence เป็น shared resource จึงต้องหยุด legacy insert ทุก account ที่ใช้ sequence นั้นหรือใช้วิธี non-decreasing ที่ทดสอบ concurrency แล้ว ไม่ reset ลงขณะ writer อื่นทำงาน
6. **Validate before admission** — ตรวจ values, NULL, times, duration, identity mappings, missing/extra rows และ Overview 7/30/90 ด้วยเวลาอ้างอิงเดียวกัน Normalize IDs/รูปแบบที่ต่างโดยตั้งใจเท่านั้น; mismatch แม้หนึ่งแถว = paused ต่อ
7. **Restore serving** — เปลี่ยน reader ไป legacy หลัง public parity ผ่าน แล้วเปิด previous compatible artifact ด้วย scheduler off/ownership legacy ตรวจ health + readiness + freshness ก่อนเปิด manual admission
8. **Restore scheduling** — ทดสอบ admission แบบไม่เพิ่ม upstream requests หากยังไม่มี budget ใหม่ จากนั้นเปิด scheduler เพียงหนึ่งช่องทางตาม approved record ดูรอบงานถัดไปก่อนปิด incident

อย่า drop v2 tables, reverse applied migrations หรือทิ้งข้อมูลใหม่เพียงเพื่อให้โค้ดเก่ารันได้ Artifact และ database migration เป็นคนละการตัดสินใจ

## เมื่อ replay ล้มเหลว

ให้ transaction ของ business rows rollback และคง admission paused ซึ่ง commit ไว้ก่อน replay แก้ต้นเหตุแล้ว retry จาก checkpoint เดิม ตรวจว่าไม่สร้าง mapping/snapshot ซ้ำ PostgreSQL sequences อาจมี gaps แม้ transaction rollback จึงไม่ใช้เลขต่อเนื่องเป็นหลักฐานข้อมูลสูญหาย

หาก data validation ไม่ผ่าน ห้ามลดเกณฑ์ parity, ลบแถวปัญหา หรือเปิด legacy ก่อนตรวจซ้ำ เก็บ metadata ของเหตุโดยไม่แนบ raw API body/token; ใช้ผู้ตัดสินใจที่ระบุใน release record เลือก fix-forward, พักบริการเฉพาะส่วน หรือกู้จาก backup

## Physical restore: ต้องอนุมัติแยก

หยุด writers ทั้งหมดและเก็บข้อมูล committed หลัง backup ที่ policy อนุญาตก่อน Restore ไปฐานแยก ไม่ทับ production ทันที ตรวจ checksum/FKs/ledger/sequences, purge ข้อมูลหมดอายุก่อน reader และพิสูจน์ roll-forward จากข้อมูลที่มีจริง หากช่วงข้อมูลกู้ไม่ได้ต้องแจ้ง RPO ตามจริงและรับการตัดสินใจก่อนสลับ connection ไม่มีขั้นใดในเอกสารนี้เรียก restore จริง

## Exit criteria

- Reader/writer/target ตรง rollback record, มี owner คนเดียว และไม่มี live lease ของ worker ที่ถูกแทน
- ผล parity ผ่านตามขอบเขต latest-daily profile ที่ประกาศ, pending cursor ไม่ถอยหรือถูกแทนจาก null เป็นค่าเก่า
- Shared sequence allocation ไม่ชน, ไม่มี duplicate snapshot/run audit จาก retry
- Collector/readiness และ alert delivery ทำงาน, metadata freshness ปกติ, upstream อยู่ใน budget และ policy
- Operator บันทึกเหตุ เวลา/RTO จริง ข้อจำกัดข้อมูล และ disposition ของ v2/backup ตาม retention ก่อนปิด incident
