# RapidAPI / TikWM live staging review

Reviewed 16 December 2026 for the existing `tiktok-scraper7.p.rapidapi.com` integration and a private functional test of `jjayallday`. This records observed public terms and operational safeguards, not a legal opinion or production data licence.

## Sources and findings

- [RapidAPI Terms, updated 13 May 2026](https://rapidapi.com/page/terms): API-specific use and rights are agreed between consumer and provider. A marketplace subscription does not establish an unrestricted storage licence from RapidAPI.
- [Provider listing](https://rapidapi.com/tikwm-tikwm-default/api/tiktok-scraper7/details): TikWM offers user/post data and invites endpoint experimentation; it links to `tikwmapi.com` for its service. The listing did not expose a separate numerical retention rule in the inspected view.
- [TikWM API terms](https://tikwmapi.com/terms): programmatic service for registered users; use must stay within authorised scope, avoid infringement/unlawful use and third-party policy violations. The inspected terms specify no numerical retention period or explicit permission for indefinite historical storage.
- [RapidAPI provider pricing](https://rapidapi.com/tikwm-tikwm-default/api/tiktok-scraper7/pricing): plans have different quotas and overage arrangements. Public pricing is not evidence of the account's active plan or remaining quota. The signed-in subscription-specific agreement was not accessible in the research browser.
- [TikWM website privacy notice](https://www.tikwm.com/privacy.html) concerns the website and is not a licence for storing returned API statistics.

## Scope ruling

Proceed only with the user-authorised, existing-key functional test against the public channel, within the provider's documented API interface. The review does **not** approve production retention, redistribution, a new subscription, or other platform permissions. No agreement is accepted or account setting changed through the browser.

No provider retention duration is inferred. `retention_days=1` in the temporary local policy is an operator upper bound, not a provider-mandated or provider-granted duration. The stronger control for this experiment is immediate destruction of the newly owned disposable PostgreSQL cluster on handled completion/failure. No new API data is backed up. Retained evidence contains counts, booleans, HTTP status/quota metadata and parser field names, not returned statistics, captions, external IDs, images or response bodies.

## Execution controls

- Exactly one fixed experiment ledger: `.local/live-smoke/initial-v2-live-smoke-budget.json`; never reset automatically across process restarts or dates.
- At most **3 HTTP attempts total**: profile, latest posts, one older page. Requests are reserved durably before dispatch, start at least two seconds apart, and have 15-second timeouts.
- Only the approved host and `/user/info`, `/user/posts` are allowed, for `jjayallday` and the existing adapter parameters. Redirects, environment proxies, caller transport overrides and automatic retries are disabled.
- Stop after transport/HTTP failure, 429 or a zero remaining quota header. Do not deliberately trigger upstream rate limits.
- Scheduler is off. Both database connections pass the local staging guard; no production connection is selected for writes.
- A fresh copy of the previously verified backup is used. Tests verify returned parsed values, status/expiry metadata, nonempty publication persistence, cursor continuation, public-table preservation during v2, rollback and Overview 7/30/90 parity.
- Final cleanup closes connections, stops only the owned cluster and validates absolute path, real parent, ownership nonce and state before removing the disposable run directory. Reports/ledger outside that directory contain no response payloads. Hard process termination may prevent `finally`; inspect owned leftover `live-tiktok-*` directories before any further experiment.

Run only after the offline tests pass:

```powershell
$env:ALLOW_TIKTOK_LIVE_SMOKE = '1'
node backend/node_modules/tsx/dist/cli.mjs backend/src/multiplatform/liveSmokeRunner.ts
```

The command is deliberately single-use for this experiment. An existing ledger blocks another automatic run even if the previous run failed. Do not delete it to bypass the request cap. A new authorised experiment needs an explicit new budget decision.

Production use remains pending a provider/subscription-specific decision covering historical storage, retention, derived analytics and applicable rights. No YouTube work is included.

## Observed live result

Executed 16 December 2026, 03:07:58–03:10:00 UTC, against a new local cluster on loopback port 55437. Result: **passed**.

- Exactly **3 HTTP requests**, all 200: profile, latest posts, one older page. No retries, quota bypass, rate-limit probing or additional API calls.
- **63 unique publication observations** verified across two successful pages; parsed profile, counters, metadata, duration, observation times, policy expiry and saved cursor matched the v2 rows.
- Public tables stayed unchanged while v2 owned writes. Rollback and repeated replay passed, with Overview parity for 7/30/90-day windows.
- Scheduler off; production writes 0. No live backup or raw response file was created. The newly owned cluster was stopped and its complete disposable directory removed after verification; filesystem absence was checked.
- Upstream returned no 429 in this run. Stopping on 429/zero quota and budget exhaustion was verified with fake transports, not by generating extra live requests.
- Full backend regression suite: **101/101**, TypeScript build passed. Independent transport/cleanup review had no remaining must-fix findings after fixed-ledger and nonempty-feed checks.

Metadata-only report: `.local/live-smoke/live-tiktok-1797390478538-36e0f2-report.json`. Fixed budget ledger remains beside it to prevent another automatic experiment. Original backup and prior staging directories were preserved.

Before durable production storage, obtain the subscription-specific answer from the provider covering: internal channel analytics and historical snapshot storage; retention/deletion limits; permission for growth/engagement calculations; display or redistribution limits. The successful functional test does not resolve those unanswered licence questions.
