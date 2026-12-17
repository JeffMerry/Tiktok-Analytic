# Production v2 preflight foundation

Status: **NO-GO for production v2**. The verifier and release-decision foundation is implemented and tested locally. No production connector, writer mode, deployment action or provider right is enabled by this work.

## Offline check

From repository root:

```powershell
node backend/node_modules/tsx/dist/cli.mjs backend/src/productionPreflight.ts --v2-release --record backend/config/production-release.example.json
```

Without `--record`, all missing gates are also reported. From `backend`, `npm run check:v2-release` runs the same offline assessment. Exit **1** and `ready:false` are the expected result for the pending example. Invalid/oversized records produce a sanitized error. This mode does not load dotenv, initialize the global database client, contact a backend, or call an upstream API.

| Gate code | What remains required |
| --- | --- |
| `POLICY_NOT_APPROVED` | Complete provider/subscription-specific operator decision record |
| `TARGET_NOT_APPROVED` | Approved target and observations from a trusted authenticated connection |
| `READER_NOT_READY` | Production runtime/reader binding and frontend access design |
| `RELEASE_NOT_READY` | Actual immutable artifact and migration verification |
| `MONITORING_NOT_READY` | Durable quota/progress, retention lifecycle and operator drill |
| `ROLLBACK_NOT_READY` | Data representability and current-snapshot replay/restore drill |

The offline command can validate the policy record's completeness. It intentionally keeps the five operational gates blocked: JSON booleans, a successful staging drill, or an API key cannot stand in for those capabilities. The pure `evaluateReleaseGates` function accepts only literal `true` values supplied by trusted verification code and returns codes in the order above. It is not an HTTP endpoint or an approval mechanism.

The existing no-argument `productionPreflight` remains a **legacy configuration/schema/checksum check**. Its successful result does not mean production v2 is ready. Production configuration now rejects staging markers and nonlegacy reader/writer modes before database queries. A subsequent [release safeguards change](release-artifacts.md) replaced the workflow with manual approval and immutable legacy artifacts; no workflow was triggered.

## Operator-controlled record

Copy the pending example to an ignored operator location such as `.local/release-record.json`. Do not fill it with passwords, connection strings, API keys or response payloads.

The policy section needs matching workspace/account/policy UUIDs and provider/access basis, the active subscription reference, a source agreement or provider response, named reviewer, approval/expiry times, and explicit decisions for historical storage, derived analytics, display, backups, disposal and quota. Retention and history must cover the declared application requirement (at least 90 days in this product).

A 90-day report compared with the previous 90 days can require **181 calendar snapshot dates**, including its baseline. A 90-day storage permission does not grant that extra history: unavailable comparison boundaries remain NULL. If complete comparisons are promised, obtain sufficient rights and adjust the declared requirement before rollout.

The validator checks structure, binding, literal approvals and validity dates. It cannot obtain external rights or authenticate an agreement. Only an authorized operator who has reviewed the actual subscription-specific evidence should issue an `operator-approved` record. Local/ephemeral/synthetic/legacy-backup policies cannot be relabeled into production rights. The checked-in example stays pending.

Target approval is a separate immutable record binding the target host/port/database/instance identity, TLS requirement, account, release SHA, artifact digest and ordered migration checksums to a reviewer and validity window. A database name such as `postgres` alone does not identify a provider instance. Keep approved records in operator-controlled storage, never accept them from browser requests.

## Context verifier contract

`verifyProductionContext(config, connect)` requires an explicitly supplied trusted connector. There is **no default production connector**. The connector must derive observed host, port, database, instance identity and TLS authorization from the actual authenticated connection; copying approval fields into observations is not verification. Production connector implementation and authorization to contact the target remain separate work.

The verifier rejects local/staging targets, unknown or mismatched bindings, expiry, missing provider operations, and changed release/checksum manifests. After matching observed identity/TLS, it uses `REPEATABLE READ READ ONLY` to inspect the account, source policy and exact ordered migration ledger. Failure closes the connection. A successful verification context exposes serialized SELECT reads and `close`, with no writer/transaction API, and retains the read-only transaction until rollback/close.

Approval/policy deadlines are snapshotted and rechecked after connection/verification and before/after queued reads. The default clock advances normally; explicit Date/clock overrides are for deterministic tests only. Caller mutation cannot extend approval deadlines. This context is for trusted backend inspection, never arbitrary SQL from a client. It is not wired into the production application runtime. A later [writer/runtime core](production-runtime-core.md) uses a separate explicit writer approval and retained transport; it does not promote a read-only context or enable a production environment mode.

Matching two manifest records alone is not proof of artifact bytes, deployed SHA or migration execution safety. The [release safeguards](release-artifacts.md) now verify archive/payload bytes and narrow schema-only migration deltas, with local rehearsal evidence. Server bootstrap, real CI/environment approval and production-v2 integration remain release gates.

## Validation, 16 December 2026

- Backend suite **172/172**, TypeScript build passed.
- Context tests cover identity/TLS/binding/release mismatches, policy expiry during asynchronous work, cleanup and serialization. In-memory PostgreSQL also confirmed that a write hidden inside a SELECT function is rejected by the retained read-only transaction.
- A retained verified local PostgreSQL copy (`frontend-serving-20261216`, port 55439) passed the legacy schema/checksum preflight through an explicitly injected query inside a read-only transaction.
- The pending release record returned all six blocking codes; a local target was rejected before its production connector spy could be called.
- Legacy business fingerprints were unchanged. Production connector calls, production writes and upstream requests were zero. The owned staging cluster was stopped after verification.

Sanitized local report: `.local/production-readiness-staging-report.json`. The successful drill validates these checks; it does not approve a production target or release.

Continue with the artifact/migration safeguards in the [readiness plan](../superpowers/plans/2026-12-16-production-rollout-readiness.md), while collecting the missing subscription/policy and target records. Production runtime, remote frontend authentication, monitoring/quota/retention and the final production rollout remain blocked.
