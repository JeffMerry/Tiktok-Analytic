# Basic monitoring on local staging

Status: implemented and exercised on a verified local PostgreSQL clone, 18 December 2026. No production deployment, database connection, scheduler, alert destination or YouTube integration was enabled.

## Enable explicitly

Use the [staging serving setup](staged-serving-rollback.md), with its verified target, bound account, explicit injected provider and scheduler off. Add backend-only configuration:

```text
STAGING_MONITORING_ENABLED=true
STAGING_MONITORING_BUDGET_ID=<explicit approved synthetic budget UUID>
```

The budget ID selects the shared subscription bucket to observe, not a per-account balance. It must match the bucket intended for the supplied adapter; monitoring configuration alone does not prove the adapter reserves against that bucket. No budget is chosen automatically. Omitting the ID reports `QUOTA_UNKNOWN` with null capacity. Do not place the token, budget binding or database configuration in browser environment variables.

Monitoring requires explicit `staging-v2` serving, scheduler `off`, a bound account and the verified local database identity. Invalid flags or budget UUIDs fail before opening a connector. Default legacy and fixed staging configurations remain unchanged. No new schema migration is needed.

## Read and interpret the report

`GET /api/staging/monitoring` requires the same private operator bearer token and server-selected workspace as staging serving. It accepts no query parameters or mutation methods. It returns `Cache-Control: no-store` and does not use the database-backed rate limiter. A process-local single-flight guard allows at most one collection per second; poll once per minute during a manual session.

The collection uses one read-only repeatable-read transaction, database time, five-second statement timeouts and a one-second lock timeout. These are per-statement limits, not a guarantee that a complete collection finishes within five seconds. Collector transport has a 15-second deadline. Collection failure returns a generic `MONITOR_UNAVAILABLE`, without raw SQL errors or connection details.

| Section | Meaning |
| --- | --- |
| `serving` | Published reader and writer; snapshot/eligibility gate failure is unavailable, with no fallback |
| `sync` | Last successful sync for the selected reader, age and latest scoped run; unknown timestamps remain null; expired audit diagnostics are omitted |
| `freshness` | Latest eligible v2 profile/publication observation fetch times and ages; publication metadata must also be eligible |
| `workers` | Running work, active legacy/v2 leases, ownership conflicts, missing or expired leases |
| `quota` | Explicit shared bucket's used units, remaining capacity, approved limit, usage percentage, window end and cooldown; no subscription identifier or credentials |
| `signals` | Stable codes and levels; no payload, caption, cursor, arbitrary error message, token or database connection string |

Freshness is explicitly based on **eligible v2 observations**, including after a validated legacy replay; it does not pretend the monitor fetched new provider data. A fetch timestamp is not an event date. The monitor is a diagnostic snapshot, not an HTTP latency probe, historical monitoring store or production readiness certificate.

| Condition | Level |
| --- | --- |
| Serving unavailable, eligible account metadata unavailable, ownership/dual-lease conflict or run without a lease | Critical |
| Bound budget held, exhausted, outside its window/approval, or in cooldown | Critical |
| Used quota ≥90% / ≥80% | Critical / warning; observation only, no automatic action |
| Unknown or unbound quota, no eligible profile, latest partial/failed run | Warning |
| Run ≥10 minutes, or running lease expired ≥60 seconds | Warning; monitor never clears the lease or repairs the run |
| Eligible observations older than 26 hours | Informational reference-age signal while scheduler is off |
| Scheduler off, no recorded successful sync or no eligible publication observations | Informational; unknown is not zero |

HTTP 503 means a critical report or collection failure; read the stable contract/code to distinguish them. HTTP 200 can contain `warning` or `maintenance`. `maintenance` means no higher-level signal was found while automatic collection is disabled; it does not mean production is ready. Reports expire after 60 seconds using `checkedAt`/`validUntil`. There are no automatic pause, retry, rollback or notification actions.

## One-shot local collector

From the backend directory, with credentials provisioned outside Git:

```powershell
$env:STAGING_MONITOR_URL='http://127.0.0.1:5002/api/staging/monitoring'
$env:STAGING_MONITOR_TOKEN_FILE='<absolute path to private token file>'
npm run monitor:staging
```

Alternatively use a privately set `STAGING_API_TOKEN`; the token-file option takes precedence. The collector accepts only literal loopback HTTP ports 5001–5099 and the exact monitoring path. It rejects redirects, stale or oversized responses. It prints the report and exits: `0` maintenance, `2` warning, `3` critical, `4` probe/configuration failure. Treat exit 4 as unavailable, never healthy. Do not paste secrets into chat or commit token files.

This command runs once. No daemon, cron, Windows task or external alert receiver is installed. A continuous collector's own heartbeat and authorized notification delivery remain a subsequent task. While the rehearsal backend is stopped, the command correctly reports unavailable.

## Verification and limits

- Backend full suite: 238/238 passed and TypeScript build passed. Final quota refinement also has targeted coverage: an expired approval remains blocked even if its numeric capacity is unknown.
- New tests cover read-only SQL, scoped binding, eligible freshness, unknown/80%/90%/zero/held/cooldown/expired quota, paused serving, expired metadata, long/orphaned/expired/dual-lease work, authentication, method/query rejection, poll limiting, safe collection errors and collector contract checks.
- Fresh verified PostgreSQL run `monitoring-20261218`, loopback 55438, two independent connections. Actual authenticated backend HTTP and the one-shot collector exercised a maintenance snapshot, quota warning, exhausted-quota 503, paused-serving 503 and overdue work with an expired lease.
- All-table fingerprints matched before/after read-only polling and after restoring every injected fault. Provider requests: zero. Production connections: zero. The backend and owned cluster were stopped afterward; original backup preserved.
- Private evidence: `.local/staging-runs/monitoring-20261218/monitoring-report.json`; private reproducible drill: `.local/staging-monitoring-rehearsal.ts`. Do not publish restored data or private configuration.

The next operational step is a broader staging fault drill and an explicitly authorized notification/acknowledgement path. Representative performance checks, collector heartbeat, production target/policy/budget bindings and release approval remain separate gates in the [production monitoring plan](production-monitoring.md).
