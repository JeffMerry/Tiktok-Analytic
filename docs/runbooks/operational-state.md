# Shared quota, durable progress and retention

Status, 18 December 2026: implemented and verified locally and on isolated PostgreSQL staging. **Production v2 remains NO-GO.** No deployment, push, GitHub settings change, production connection, real provider request or YouTube integration was performed.

## Migration and progress

The new migration `20261218000000_operational_state.sql` adds per-run committed pages, sweep completion, profile/video processing evidence, sanitized error messages and audit expiry. Existing applied migration files remain unchanged. New runs initialize known progress explicitly; a page and its progress commit together and duplicate page keys do not increment twice.

Historical backfill copies only explicit numeric page counts and boolean sweep values still present in the cursor. Missing/pruned evidence remains NULL. Existing observations can prove a profile was saved; their absence cannot prove zero. Historical video processing totals remain unknown because observations may have been purged. Arbitrary historical messages are removed from the cursor; durable errors use a fixed diagnostic vocabulary and generic messages, without copying upstream payloads or credentials.

`readRunProgress` selects a run by workspace/account UUID and run UUID, without a ten-run limit. The status list still shows the latest ten runs, but its values come from durable run columns instead of the pruned cursor. Processing evidence remains available until its approved audit deadline; expired evidence returns NULL even when the purge worker is stopped. The worker also clears expired stored evidence. Minimal run identity/status/timestamps and first-party request counters remain operational records; their production retention/disposal must be covered by the operator decision rather than assumed exempt from policy.

`api_requests` retains its existing logical request-start meaning. `quota_units` is the new nullable charged reservation total: it includes uncertain dispatches, not just successful HTTP responses. Unknown historical totals remain NULL. No frontend audit screen or public SQL endpoint was added. Frontend compatibility for nullable historical progress belongs to the serving integration before rollout.

Legacy replay now refuses unknown progress with `LEGACY_REPLAY_PROGRESS_UNKNOWN`, before replay writes. It reads durable progress instead of replacing missing cursor entries with zero. Retention can make old evidence unavailable; this deliberately blocks that rollback path until a reviewed compatibility strategy exists.

## Shared request budget

`ProductionBudget` receives an explicitly supplied transactional database and subscription bucket ID. It has no default database, provisioning command or implicit allowance. A bucket has one unique opaque subscription key, provider, finite window, operator approval deadline, cap, remaining quota and audit deadline. Production must map every instance using the same real subscription to the same bucket; an API key alone is not approval and the test fixture buckets do not grant provider rights.

Reservation locks the bucket, reads the database clock **after acquiring the lock**, validates the running account/provider/run and atomically increments usage, per-run charged units and a reservation row. Unknown/zero quota, expired approval/window, a blocked bucket or exhausted cap refuses the request. A failed transaction consumes nothing. A crash after committed reservation keeps that unit charged; there is no speculative refund or automatic reset.

`createBudgetedProvider` owns a TikWM adapter with a scoped transport. Every actual adapter request reserves quota, rechecks the budget and writer authority, then dispatches. Endpoint/parameter allowlists are fixed; redirects and proxy fallback are disabled. The owned default axios transport has no automatic retry loop or fallback provider. A caller retry invokes the transport again and requires a new reservation. A custom injected transport is a trusted one-attempt test dependency, not an arbitrary retrying client.

HTTP 429 holds the shared bucket using Retry-After seconds or an HTTP date. Missing/invalid Retry-After conservatively holds it through the current window. Remaining-quota headers can only reduce the local allowance. Network failures become unknown outcomes; non-success HTTP outcomes remain charged. Authorization headers, keys, URLs, response bodies and freeform exceptions are not persisted in the ledger.

The production runtime core recognizes the issued budgeted provider and supplies run scope through AsyncLocalStorage, avoiding a second logical reservation. Lease/policy authorization is rechecked after quota work. The earlier reservation-callback seam remains available for isolated core tests; production serving must use the budgeted adapter and approved database wiring. The environment/HTTP production mode is still unavailable, so this round does not certify arbitrary injected providers as safe.

## Retention and serving

An immutable source policy can now carry an explicit expiry. Production writer transactions require its expiry to match the reviewed policy evidence, and new data/audit expiry is capped by that policy and its retention days. A source policy lacking expiry cannot authorize the analytics-purpose reader; old imported records remain usable only under their distinct staging/verification contract, not as proof of production rights.

The direct reader checks row expiry, policy expiry and the fetched-time retention cap before selecting observations or metadata. Images use the same scoped reader, and v2 report responses are no-store. These checks remain effective when the purge worker is stopped. No export endpoint was introduced; a future export must reuse these eligibility checks. The legacy public analytics/backup tools were not retroactively certified for this policy model.

`purgeRetentionBatch` operates on an explicit pinned connection, serializes purge workers and processes bounded batches. It deletes expired observations and mappings, cascaded revision references, expired publication metadata and matching edges, and clears expired provider account fields while preserving manual locator/team notes. Expired reservation rows are removed without refunding the shared bucket. Expired run evidence is cleared. Each successful batch records a durable completion checkpoint; a failure rolls back both data changes and that checkpoint.

The limit is per selected category, not a universal bound on cascading FK rows or elapsed time. Batch size defaults to 100, maximum 1000. Restore cleanup iterates at most 1000 batches and fails closed if incomplete. Older archives lacking the new schema use the previous explicit-row-expiry cleanup; they still require migration and the new purge before serving. Production authorization for old archives/unknown lifetime records remains a separate gate.

No scheduler was enabled. A production purge cadence, operational alerting, verified role/connection and operator acknowledgement remain deployment prerequisites. Reader guards are the protection during a worker outage; an old successful checkpoint is not readiness by itself.

## Backup lifetime

New `stage-backup` calls require `STAGING_BACKUP_TTL_SECONDS` (1–86400) and `STAGING_BACKUP_REVIEWER`. This is a local rehearsal limit, not permission to retain provider data for a day. Actual production backup lifetime must be justified by the subscription-specific decision and data expiry. No production backup approval was created or exercised.

`stage-restore-backup` rejects missing/expired lifetime before allocating the restore database. The lifetime helper validates the archive hash, private backup directory containment, resolved paths and regular-file status. Disposal removes only the exact expired matching archive, with no recursive deletion, and returns a receipt. It does not remove an original baseline backup or invent lifetime approval for historical backups. Receipts/manifests and retained rehearsal database files need their own operator-approved disposal policy before a real rollout.

## Evidence

- Backend regression: **216/216**, TypeScript build passed. Additional targeted quota/retention checks cover the final guards. Tests cover migration backfill/unknowns, thirteen-run history, duplicate-page idempotency, quota cap/crash/429/unknown quota, scoped transport, redaction, expiry with worker stopped, purge rollback and backup lifetime/path/hash protection.
- PostgreSQL 18 run `operations-20261218-final`, loopback 55438, three independently verified connections: twenty concurrent reservations admitted exactly three; reserved/crashed outcomes remained charged. A separate test held a budget row lock until its approval expired; the waiting reservation was rejected with usage still zero.
- Thirteen fake syncs made 26 synthetic transport calls. Old progress survived cursor pruning; policy/audit expiry was denied before purge. Bounded purge used a per-category limit of two and cleared revision references without changing the public inventory after fixture setup. Synthetic fixtures were added before that comparison baseline.
- The operational migration and earlier pending revision-table migration applied on the restored local copy; replay was idempotent and original public business data was unchanged. This tests the reviewed staging path, not production migration authority.
- A new 60-second local backup restored into a separate local database with exact inventory/FK verification and purge before readers. Later restore failed with `BACKUP_EXPIRED`, and the matching test archive was physically deleted with receipt hash `7b1497c291429827dadc629e3a6964b8a973af7f307e3f87fca10eb1a081c4b2`. The original baseline archive was preserved.
- All clusters created for this round were stopped. No upstream requests or production connections. Private reports/reproducer: `.local/staging-runs/operations-20261218-final/operations-report.json`, `budget-clock-report.json`, `staging-postgres/backup-disposal-receipt.json`, `.local/task4-rehearsal.ts`, `.local/task4-clock-rehearsal.ts`. Final test output: `.local/task4-completion-tests.log`.

## Remaining before production

This migration intentionally changes operational columns/backfill and redacts old diagnostics. The earlier schema-only production migration verifier intentionally rejects that broader change; do not bypass it. A separately reviewed preservation/backfill procedure and fresh permitted snapshot rehearsal are required before a production migration can be authorized.

Production connector/role/bucket provisioning, actual provider policy/retention/backup approval, frontend/runtime binding, current-data rollback compatibility and monitoring/operator drills remain blocked. The offline preflight still reports NO-GO. Continue with serving/data-aware cutover and rollback integration, then monitoring and the complete release package; do not enable production merely because local tests pass.
