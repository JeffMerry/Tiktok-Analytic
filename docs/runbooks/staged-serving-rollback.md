# Staging serving and rollback — 18 December 2026

Status: local staging verified; **production remains NO-GO**. This work adds no production runtime mode, migration, deployment, provider request or YouTube integration.

## Explicit serving configuration

Keep the verified local target, bound workspace/account and policy configuration from the [runtime setup](staged-serving-reader.md). Backend flags:

```text
SYNC_WRITER_MODE=staging-v2
DATA_READER_MODE=staging-v2
SYNC_SCHEDULER_MODE=off
STAGING_SERVING_ENABLED=true
STAGING_SERVING_SOURCE_INSTANCE=<verified import source instance>
```

The factory additionally requires an explicitly injected provider. Environment flags alone cannot enable the default live adapter in this mode. Use a synthetic provider and disabled outbound image transport for rehearsals. Ordinary legacy and fixed staging-v2 configurations retain their existing behavior.

Frontend configuration, with the existing private token and loopback-origin restrictions:

```text
NEXT_PUBLIC_DATA_MODE=staging-serving
STAGING_FRONTEND_ENABLED=true
STAGING_SERVING_ENABLED=true
STAGING_API_BASE_URL=http://127.0.0.1:5002/api
STAGING_API_TOKEN=<private server token matching backend SYNC_API_TOKEN>
```

The public mode is selected at frontend build time. Never put the private token in a `NEXT_PUBLIC_*` variable. See [frontend staging setup](frontend-staging-v2.md) for the existing localhost and proxy restrictions.

## Operator sequence and report contract

Use a fresh restored stage and a pinned `openVerifiedStage` control connection. These are typed operator helpers, not public transition endpoints:

1. Call `initializeStagedServing` with the verified workspace, account, source instance, import policy and provider. It checks legacy/v2 parity, replay eligibility and a drained worker, then publishes a read-only legacy snapshot.
2. Start the explicitly configured backend and frontend. `/api/serving/analytics/<report>/<username>` selects the published reader; `/api/serving/sync/<username>` selects matching read-only sync status. Health identifies the opt-in serving capability.
3. Call `completeStagedCutover`. Admission pauses while workers drain and tail reconciliation/parity run. Only the final committed checkpoint publishes v2 serving. A draining result requires another operator attempt after the lease drains.
4. Exercise synthetic sync and verify new publications through v2 before legacy mappings exist.
5. Call `rollbackStagedRuntime`. It pauses admission, drains v2, checks compatibility, replays and verifies parity before publishing legacy. A blocked or failed attempt stays paused and the serving endpoint returns 503.
6. Validate all reports and repeat replay to check idempotency. Stop the owned backend and staging cluster; retain evidence and backups only under their approved expiry.

Reports return explicit `apiVersion: 1` for legacy numeric IDs or `apiVersion: 2` for v2 UUIDs, plus `serving.mode`, a publication epoch, and `readOnly`. Reader selection and report queries share a read-only repeatable-read transaction. The frontend adapts each response by its version. Missing observations and unknown historical progress remain null/display “—”. Paused serving has no automatic fallback to stale public data.

Legacy serving is an immutable, scoped snapshot: each read checks policy/retention eligibility and fingerprints of that account's public business and sync rows. Changes to those rows invalidate serving; unrelated account changes do not. After rollback, **legacy collection remains fenced off**. Resuming a legacy collector needs a separate reviewed transition; this drill proves read-only recovery, not automatic worker recovery.

## Compatibility and sequence holds

Replay rejects values outside legacy INT range, missing required profile counts, lossy durations, oversized or ambiguous identities, unsupported metric quality, unknown new-run progress/cursors, active runs, and expired or unauthorized evidence. It never clamps, truncates or substitutes zero to make a replay pass.

Replay briefly takes EXCLUSIVE locks on the four public business tables and locks their serial sequences using `ALTER SEQUENCE` with the existing cache setting. It never resets sequence heads. Misaligned heads, unsupported sequence settings or insufficient capacity hold recovery for separately reviewed global maintenance. This can delay writes for other accounts; staging measured a concurrent insert waiting and then succeeding with a distinct ID. It is not permission to run global maintenance on production.

This conservative approach follows PostgreSQL's sequence behavior: `setval` changes are not rolled back, and ALTER SEQUENCE takes locks that block concurrent sequence operations. Already allocated cached values require care. See [sequence functions](https://www.postgresql.org/docs/18/functions-sequence.html) and [ALTER SEQUENCE](https://www.postgresql.org/docs/18/sql-altersequence.html).

## Rehearsal evidence

Local run: `.local/staging-runs/serving-rollback-20261218/`. Private reports and the rehearsal script remain outside Git; do not publish restored data, credentials or raw provider payloads.

- Actual restored PostgreSQL, four independent pinned connections, backend HTTP on loopback port 5002; the frontend server proxy function called that HTTP backend. This was not a browser or running Next-server end-to-end test.
- Serving contracts followed 1 → 2 → 1 across seven reports, sync status, and Overview periods 7/30/90. A newly synced v2 publication was readable before its legacy mapping existed.
- An overflowing metric held rollback without changing public data. An injected replay-storage failure rolled back public business changes. Both cases denied serving while paused.
- Successful replay preserved report period/daily/cohort values; repeat replay created no duplicates. A concurrent insert for another account waited for locks and received a distinct ID. Public-data drift subsequently denied serving.
- Fixture recovery elapsed 10.41 seconds including validation calls. This is not a production RTO or SLA.
- Two synthetic adapter calls, zero upstream requests, zero production connections. Final-source sequence guard passed on PostgreSQL with unchanged heads. The owned cluster was stopped after verification.
- Backend regression suite: 232/232 passed; TypeScript build passed. Coverage includes pure compatibility failures, transactional sequence holds, HTTP reader selection and frontend contract/proxy checks. Frontend lint and production builds passed for both legacy and staging-serving modes. These are local builds, not deployments.

## Remaining before production

Basic local signals can now be inspected using the [staging monitoring endpoint and one-shot collector](staging-monitoring.md). It performs no automatic recovery or notification.

Production orchestration and target binding, approved provider operations/retention, current backup restore evidence, representative query/lock-duration benchmarks, release artifact/config verification, monitoring and an operator-approved release window remain gates. A production rollback must also resolve collector admission explicitly. Follow the [production rollback plan](production-rollback.md); this successful local drill does not authorize deployment.
