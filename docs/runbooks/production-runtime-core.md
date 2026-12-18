# Production runtime core and admission safeguards

Status, 17 December 2026: **production v2 remains NO-GO**. This round adds a server-side writer/runtime core and tests it locally. It does not add a production environment mode, connector, HTTP activation path, scheduler authority, real quota ledger, monitoring service or rollout command.

## Authorization and connection ownership

`verifyProductionContext` still grants reads only. A separate `verifyProductionWriterContext(config, writerApproval, connect)` requires an explicit writer approval in addition to the policy/target/release evidence already required by the read verifier. It initially verifies the captured connection in a read-only transaction, ends that verification transaction, and retains that same transport for the separately authorized writer session. No default production connector is provided.

Writer approval binds the account/workspace/provider/policy/access basis, actual instance identity, release SHA, named reviewer, UTC validity window, operation `tiktok-runtime-write`, and `providerRequests: reserved-only`. There is no checked-in real approval. The factory returns an in-process branded capability; a stage context, read-only context or object with copied fields cannot be passed as a writer capability.

Each writer transaction rechecks the account UUID and handle, provider/policy/retention/allowed operations, ordered migration checksums, and ownership checkpoint. The checkpoint must explicitly identify `environment: production` and the approved `release_sha`, with no `stage_only` marker. It locks ownership and policy/account rows while writing. Approval expiry is checked before and after asynchronous queries and before commit; a failure rolls the transaction back. Failed rollback closes the transport and prevents reuse. This check trusts the authenticated observations supplied by a future connector; this round does not implement or exercise that connector against a real target.

The context query is a trusted store interface, not a SQL endpoint. Reads outside a write transaction use a database read-only transaction. Runtime shutdown waits for the locally running worker to settle before releasing the pinned connection. Operator-level pause is durable in the shared ownership row, not a process-local boolean.

## Runtime behavior

`createProductionRuntime` accepts only the issued writer capability, the same server-selected binding, an explicit provider, scheduler-off configuration and a request-reservation function. It never creates a provider or database connection implicitly. It pins account lookup to UUID, so a reused or ambiguous handle cannot select another account. A profile returned for a different account is rejected.

Before dispatch, the runtime verifies the lease, invokes the supplied quota reservation, checks approval again and verifies/renews the lease while recording the request start. A quota denial, expired approval or replaced lease prevents the provider call. Reservations are an injected contract in this round; the shared durable reservation implementation and transport retry/redirect coverage remain Task 4. Unit tests deliberately inject no-op/failing reservations and fake providers; these are not operational quota evidence.

`pauseV2Admission` locks the shared ownership row, sets `paused/draining_v2`, and reports whether a valid worker is still draining. Existing leased workers can finish; new manual/backfill jobs are refused. There is no resume or ownership-promotion shortcut. Legacy draining now requires the explicit `draining_legacy` phase; an arbitrary paused state no longer permits legacy writes.

## Online writer inventory

| Path | Guard in this round | Remaining production work |
| --- | --- | --- |
| GET/POST track and backfill | Both use the same `SyncService.start`; startup maintenance blocks acquisition, shared account ownership fences scoped legacy/v2 stores | Bind the future production HTTP runtime and account to the verified capability |
| Direct `run`/`start` | Production core validates account/source/mode, ownership and lease; startup maintenance blocks both methods | Keep these as trusted server entry points |
| External cron | Scheduler off rejects the cron route; production core rejects cron/scheduler sources | Explicit single-authority design and quota implementation |
| Internal cron/startup catch-up | Existing scheduler-off branch installs no cron task and performs no catch-up | Production scheduler activation remains unavailable |
| Image metadata refresh | Disabled during maintenance, on staging, on explicitly fenced legacy workspaces, and by the production-core contract | Wire the same disabled setting into future production serving; no direct TikWM fallback |
| Migration/import/cutover/admin scripts | Separate trusted operator tools and existing staging/approval guards | Inventory and freeze external jobs/manual tools before any real window; runtime admission cannot fence arbitrary SQL by an operator |

`SYNC_ADMISSION_MODE=paused` is a startup maintenance setting and requires `SYNC_SCHEDULER_MODE=off`. Invalid values fail before opening a runtime. Legacy default stays open and performs no extra v2 query. Supplying `SYNC_WORKSPACE_ID` now explicitly installs the legacy ownership fence and disables its independent image metadata writer. This local change does not update deployed environment variables or stop an already running process. During a real window every worker must use compatible fencing; an unfenced old process must be stopped separately.

Image reads may still download an already tracked CDN image. Disabling metadata refresh prevents the separate TikWM metadata request and legacy UPDATE; it does not claim to block every outbound image download. Reader/cache retention enforcement remains separate work.

## Evidence and limits

- Full backend regression passed **205/205**, and TypeScript build passed. The new runtime tests cover separate writer approval, forged/read-only context rejection, account/scheduler binding, reservation order and denial, stage marker rejection, migration changes, expiry rollback, replaced leases, shared pause/drain and provider-account mismatch.
- Tests using production-shaped records run only against isolated PGlite with fabricated unit approvals and connector observations. They do not grant rights or demonstrate real production TLS/instance validation.
- A fresh PostgreSQL 18 restore, named `runtime-authority-20261217`, loopback port 55438, used three independently verified staging connections. Shared lease blocked a second worker, pause blocked new work while the existing worker completed, expired/replaced workers could not write, and a replacement worker succeeded.
- That PostgreSQL drill used the genuine staging factory and synthetic policy, not a production-shaped context or relabeled stage identity. It added synthetic fixtures before the comparison baseline; public business/control inventory stayed unchanged during the worker test. Four fake provider calls, zero upstream requests and zero production connections.
- The owned cluster was stopped. Private evidence is `.local/staging-runs/runtime-authority-20261217/authority-report.json`; the local reproducer is `.local/runtime-authority-rehearsal.ts`. Backend regression output is `.local/runtime-authority-full-tests.log`.
- No migration file was changed or added in this round. No frontend change, GitHub settings update, push, deployment, live API request, production database operation or YouTube integration was performed.

## Next dependency

The [operational state round](operational-state.md) now implements and rehearses durable progress, shared reservations and retention on staging. Production wiring/provisioning remain blocked. Then bind the production reader/HTTP runtime and complete data-aware cutover/rollback and monitoring/operator drills. Keep the offline operational gates blocked until actual integration evidence exists; this core alone does not satisfy release readiness.
