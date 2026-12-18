# Frontend v2 on local staging

The default deployed frontend still uses the legacy API. V2 is an explicit build-time option for an isolated local rehearsal. Keep the existing dark theme and fonts.

## What is connected

- Overview uses the v2 report directly, including 7/30/90 days, cumulative follower lines and daily net follower bars.
- Videos unwrap the v2 pagination envelope, retain UUIDs, and keep exact counters through formatting and additional pages.
- Calendar adapts v2 publications into Bangkok dates and displays missing measurements as `—`. V2 currently offers monthly data only, so its staging UI exposes the month view; legacy yearly view remains available in legacy mode.
- Posting-time analysis displays the observed weekday/hour slots and sample counts returned by v2. It does not invent the legacy recommendations, ER, daily charts or heatmap fields absent from this contract.
- An unsafe integer is displayed exactly as text. Recharts receives only safe integers; any omitted unsafe follower points have an expandable list of exact values. NULL remains unknown, while a measured zero remains zero.

Browser requests go to `/api/staging`. A Next.js Route Handler verifies local access, the server opt-in, backend `dataMode=staging-v2`, and scheduler `off`, then injects the private staging token. Only allowed GET reports, image proxy and sync status are forwarded. Track/backfill/cron and write methods are blocked. Responses are bounded, uncached, and sanitized on error; cookies and browser credentials are not forwarded. The private token is never a `NEXT_PUBLIC_*` variable.

The bridge permits literal loopback backend targets on ports 5001–5099 only. Bind Next.js to `127.0.0.1`; this bridge is not an authentication design for a remotely accessible staging site. It remains disabled in the normal frontend build.

## Reproduce a fresh synthetic drill

From repository root, choose a **new** run name beginning `frontend-serving-`. Stop an earlier owned test cluster on 55439 first; do not overwrite a completed evidence copy.

```powershell
$env:STAGING_RUN_ID='frontend-serving-20261216-review'
$env:STAGING_PORT='55439'
$runRoot=Join-Path '.local/staging-runs' $env:STAGING_RUN_ID
New-Item -ItemType Directory -Force $runRoot | Out-Null
Copy-Item '.local/staging-runs/multiplatform-20261215-verified/staging-postgres/rehearsal-backup.json' (Join-Path $runRoot 'latest-backup.json')
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts prepare
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/cli.ts stage-migrate
node backend/node_modules/tsx/dist/cli.mjs backend/src/ops/frontendStagingFixture.ts
```

The last command holds a synthetic-only API on `127.0.0.1:5002`. It adds two test clips to the restored copy: one exact BIGINT and one missing-metrics clip. It suppresses remote image metadata in that copy so browser checks make no CDN requests. Original public business tables remain unchanged. The intentionally oversized counter prevents a legacy replay of this fixture; this drill is disposable serving evidence, not a rollback-compatible dataset.

In another PowerShell terminal at repository root:

```powershell
$env:STAGING_RUN_ID='frontend-serving-20261216-review'
$settings=Get-Content (Join-Path (Join-Path '.local/staging-runs' $env:STAGING_RUN_ID) 'frontend-runtime.json') -Raw | ConvertFrom-Json
$env:NEXT_PUBLIC_DATA_MODE='staging-v2'
$env:STAGING_FRONTEND_ENABLED='true'
$env:STAGING_API_BASE_URL=$settings.apiBaseUrl
$env:STAGING_API_TOKEN=$settings.token
npm --prefix frontend run build
node frontend/node_modules/next/dist/bin/next start frontend --hostname 127.0.0.1 --port 3401
```

Open `http://127.0.0.1:3401`. A staging notice identifies test data. Overview's reload button reloads stored reports and does not start live sync. Server-only settings must remain present when starting Next.js, not just while building it. Rebuild when changing `NEXT_PUBLIC_DATA_MODE`.

Do not copy the generated private JSON into Git. After inspection, stop both Node processes with Ctrl+C and stop the same named PostgreSQL cluster:

```powershell
node backend/node_modules/tsx/dist/cli.mjs backend/src/staging.ts stop
```

Return to the existing frontend by unsetting the staging settings, selecting `NEXT_PUBLIC_DATA_MODE=legacy`, and rebuilding with the usual `NEXT_PUBLIC_API_URL`. No existing `.env.local`, production environment, deployment workflow or production database is modified by the drill.

## Verified 16 December 2026

Run `frontend-serving-20261216`, PostgreSQL 55439, API 5002, Next.js 3401, restored the previously verified frozen v2 backup. The frontend built in both legacy and staging-v2 modes; frontend lint/TypeScript and backend build passed. Backend suite passed **119/119**, including proxy and exact-metric adapter tests. Public browser assets did not contain the staging operator token.

Browser checks covered all four pages. Overview displayed the exact `9,007,199,254,740,993` value and loaded 7/30/90-day reports; the 90-day daily bar view worked. The video library appended a second page, showing 40 clips. Calendar displayed both synthetic clips on the correct Bangkok day, preserving unknown counters as `—`. Posting-time analysis rendered observed slots without fabricated legacy fields.

An HTTP drill checked all seven report endpoints, period lengths, exact/NULL values, mutation rejection (405), and temporary paused ownership rejection (503). Legacy business fingerprints still matched the migration baseline. Synthetic provider calls: two; live upstream requests: zero; production writes: zero. Sanitized evidence is retained locally at `.local/staging-runs/frontend-serving-20261216/frontend-verification-report.json`.

Production target/policy/retention approval, durable operations and a separately approved release remain required before rollout.

After verification, both Node services and the owned PostgreSQL cluster were stopped. Frozen seed and completed local evidence were retained.

## Optional serving selector

For the explicit local `staging-serving` mode that follows a validated legacy/v2 checkpoint, see [staging serving and rollback](staged-serving-rollback.md). Fixed `staging-v2` remains version-2-only; neither mode switches the deployed frontend.
