# Staged v2 serving reader — 16 December 2026

This implementation is a production-reader foundation validated on local staging. It does not enable a production v2 mode or switch the deployed frontend.

## Runtime and access

`createDataRuntime` selects one database for sync, report reads, health checks, rate limits, and image lookup. Both staging modes require the existing verified local database identity and `SYNC_SCHEDULER_MODE=off`. Unknown modes and differing reader/writer modes fail before connecting. `DATA_READER_MODE`, when supplied, must exactly match `SYNC_WRITER_MODE`.

The server selects `SYNC_WORKSPACE_ID` and optionally `SYNC_ACCOUNT_ID`. Without an account ID, exactly one account must exist in that workspace. Requests cannot select another workspace or account. Staging APIs require `Authorization: Bearer <SYNC_API_TOKEN>`; the token must contain at least 32 characters. Keep tokens outside Git and browser bundles.

In `staging-v2`, `/api/analytics/*` responds 409. Use `/api/v2/analytics/*` explicitly. Default `legacy` mode keeps the existing routes and DTOs and does not expose the v2 API. Every v2 report and image lookup checks that writer ownership is still `v2` with provider `tiktok_rapidapi` within the same read-only repeatable-read snapshot. Paused/legacy ownership returns an unavailable response; there is no fallback to public tables.

## V2 contract

All successful report responses use `{status: "Success", apiVersion: 2, data: ...}`. IDs are v2 UUIDs; platform video IDs remain strings. Integer counters are JSON numbers only within the JavaScript safe integer range; otherwise they are decimal strings. Derived values outside safe precision are decimal strings. Missing measurements remain `null`, with per-observation status and original timestamps.

| Path below `/api/v2/analytics` | Data / options |
| --- | --- |
| `/overview/:username` | Profile, quality, current/previous period, comparisons, daily history, cohort, top videos/gainers; `days=1..365`, default 7 |
| `/channel/:username` | Same report model as overview; this is a new versioned contract |
| `/growth/:username` | `days`, Bangkok timezone, `chartData` daily points, comparison `summary` |
| `/videos/:username` | `data` rows plus `pagination`; page 1..1000000, limit 1..100; optional search (max 500 chars) |
| `/calendar/:username` | `year`, `month`, publication rows, summary; year 2000..2100, month 1..12 |
| `/best-time/:username` | Observed Bangkok weekday/hour `slots`, sample counts and average views |
| `/trends/:username` | Eligible account history with dates/status; no generated gap values |
| `/proxy-image?url=...` | Only a known eligible image from the bound account; existing URL/DNS/redirect/raster checks apply |

Videos sort by `posted_at`, `views_count`, `likes_count`, `comments_count`, or `shares_count`, with `order=ASC|DESC`. Sorting and pagination happen in SQL; aggregate/delta calculations use exact integer arithmetic.

Account metadata, publication metadata, and observations each require their own matching source policy and unexpired retention. The staging reader requires operation `verify`; it does not infer permission for production analytics. Expired observations are excluded before latest selection, so an older eligible observation may be returned with its original timestamps. Overview uses complete past Bangkok calendar days, excludes today, and reports unavailable deltas as null when boundary coverage is incomplete.

Staging images use `Cache-Control: no-store`. Both staging modes disable the metadata refresh fallback and its legacy updates. Fetching an authorized image may contact its CDN; the automated rehearsal uses no outbound image transport or live TikTok API.

## Rehearsal

Use a dedicated restored stage, not a production target or the previous live-smoke run. The command uses a synthetic provider with no RapidAPI credentials. Run from repository root after preparing and migrating the named stage according to the [staging runbook](multiplatform-staging.md):

```powershell
$env:STAGING_RUN_ID='serving-reader-20261216'
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-serving-rehearsal
```

The rehearsal selects the restored account on the server, performs cutover, syncs a synthetic publication with no legacy mapping, and reads it through the HTTP v2 API before replaying rollback. The v2 API must refuse reads after ownership changes. Local reports live below `.local/staging-runs/<run>/staging-postgres/`; no credentials or source payloads belong in Git. Do not rerun a completed mutable rehearsal against a frozen evidence database; restore a fresh named copy instead.

## Remaining release work

Production policy/retention approval, target verification, migration/artifact safeguards, frontend adoption of UUID/exact-counter DTOs, durable monitoring/quota/retention jobs, and an approved release/rollback window remain separate gates. The overview query currently ranks eligible observation history in SQL; benchmark indexes and query plans at the intended production size before rollout. No production database, deployment, live API budget, or YouTube integration is part of this change.

Completed drill and outcomes: [16 December rehearsal evidence](serving-rehearsal-2026-12-16.md). Backend regression suite: 112/112 passed; TypeScript build passed. The owned rehearsal cluster was stopped after verification.

Frontend adoption has now been exercised on local staging: see [frontend v2 setup and evidence](frontend-staging-v2.md). This does not approve production deployment or provider retention rights.
