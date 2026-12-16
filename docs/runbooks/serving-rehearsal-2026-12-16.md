# Local serving rehearsal — 2026-12-16

A fresh isolated PostgreSQL copy and temporary loopback HTTP server passed the serving rehearsal at **2026-12-16 05:02:04 UTC**. This is staging evidence only; production rollout gates remain separate.

The frozen seed was the prior verified rehearsal backup, copied into the new `serving-reader-20261216` run. Its SHA-256 was `17ad1b57ef31cec2ad4f59a2a0c5a241d80de1abb6e33d5a9c90a93cc9fbe9a4`. Restore verification compared row counts and full-table fingerprints. Migration applied only `20261216020000_legacy_observation_revisions.sql`, with original tables unchanged.

The application and writer used the same verified `DataRuntime`. A synthetic provider produced one new publication. The HTTP videos endpoint immediately returned its actual v2 UUID and external identifier before any legacy mapping existed. Legacy business fingerprints stayed unchanged during the v2 write. Overview, channel, growth, calendar, best-time, and trends each returned HTTP 200. The old analytics endpoint required the v2 path with HTTP 409.

Rollback replayed the new publication into the legacy store. The existing v2 HTTP reader then returned HTTP 503 because ownership had switched. The synthetic provider received two in-process calls; upstream requests and production writes were both zero.

Raw sanitized result: `.local/staging-runs/serving-reader-20261216/staging-postgres/serving-reader-report.json`. The owned PostgreSQL cluster on loopback port **55438** was stopped after verification. Backup, restored data, and local reports remain available. No connection URI, token, real handle, payload, or password is included in this report.

The reusable CLI entry is `stage-serving-rehearsal`. It requires an independently verified local stage and a synthetic provider; it performs a cutover, synthetic sync, HTTP checks, rollback replay, and stale reader check. Use a fresh restored run for each rehearsal rather than treating the resulting mutated copy as the frozen source.

Validation: backend TypeScript check and the PGlite reader tests passed. This drill checks serving and ownership behavior; it does not establish production provider rights, monitoring approval, durable quota coordination, or a deployment release decision.
