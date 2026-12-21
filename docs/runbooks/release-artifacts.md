# Verified release artifacts and schema-only migration

Status, 16 December 2026: implemented and rehearsed locally; **production v2 remains NO-GO**. No push, deployment, GitHub settings change, production database connection, provider request or YouTube work was performed in this round.

## What changed

The deployment workflow previously built inside the serving checkout before preflight. The replacement builds a candidate once in CI for the exact commit, records SHA-256 hashes for the archive and every payload file, verifies the migration manifest, and transfers an immutable artifact. It never pulls or builds inside the running release directory.

The workflow is now manual, restricted to `main`, requires `confirm_legacy_release=true` and the repository variable `PRODUCTION_DEPLOYMENT_ENABLED=true`, serializes production runs, and targets the `production` environment. It checks that required reviewers exist before building. An API permission failure blocks the workflow. **This file does not configure environment reviewers**; an administrator must configure them and ensure the workflow can read their configuration. No repository settings were changed. See [GitHub environment configuration](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) and the [environment REST API](https://docs.github.com/en/rest/deployments/environments).

Checks and artifacts belong to the same workflow run and commit. `build-release.cjs` rejects a different Git HEAD, dirty relevant sources and overwriting an existing candidate. CI performs a fresh TypeScript build; the builder itself does not prove that a developer's preexisting `dist` matches source. Do not use an old local build as production evidence.

## Future legacy deployment prerequisites

This is an operator preparation list, **not a command to execute now**. The activation CLI only supports Linux and legacy mode. It does not enable v2, perform migrations, import data or grant provider rights.

The server must already have a private, operator-owned release root:

```text
/home/jeff/apps/tiktok-analytic-releases/
  runtime/.env
  approvals/<candidate-sha>.json
  archives/<previous-sha>.tar.gz
  archives/<previous-sha>.json
  releases/<previous-sha>/release-manifest.json
  current -> releases/<previous-sha>
```

The previous release must contain the verified payload, installed dependencies, and support the release SHA health response. Bootstrap requires a separately reviewed maintenance procedure for the existing PM2 service; this change deliberately refuses to convert the old serving checkout automatically. Candidate archives exclude credentials, dependencies, source checkouts and `.local` data. Private runtime configuration stays outside releases and is supplied explicitly to preflight and PM2.

An operator-controlled approval record copies the candidate manifest's `sha`, `artifactSha256` and ordered `migrations`, with `status: operator-approved`, `environment: production`, `mode: legacy`, a named reviewer, UTC `approvedAt`/`expiresAt`, and `environmentSha256` for the reviewed private environment file. Keep approval records off Git, independent of transferred candidate files. No checked-in approved example or automatic approval generator is supplied.

Activation verifies the existing release/archive, approval validity, exact candidate SHA, archive hash, safe tar entries, complete file inventory and migration checksums. It installs locked production dependencies with lifecycle scripts disabled in a separate pending directory, then runs legacy preflight. It rechecks payload hashes and approval/environment immediately before publishing. A preflight failure leaves `current` and PM2 untouched.

After PM2 starts the candidate, local health must report `status: OK`, `dataMode: legacy` and the candidate `releaseSha`. Only then does `current` advance and `previous` record the old release. A failed activation attempts to restart the previous artifact and verify its SHA health before restoring the pointer. Failed rollback is reported explicitly; it does not silently report success. This is **application release recovery**, not the data-aware v2 rollback still required for cutover. Keep the runtime environment unchanged throughout activation; the root and dependency cache must be restricted to trusted operators.

## Verified schema-only migration

`applyVerifiedMigrations` runs on one pinned database connection. Before SQL, migration versions/checksums must exactly match the approved manifest. Within the migration transaction, it locks existing application tables and compares their inventory with the backup baseline.

After SQL, every existing business and control table must retain its complete row fingerprint and count. Only the exact approved migration ledger additions are allowed; previous ledger rows, checksums and timestamps cannot change. Only explicitly approved new empty tables may appear. Failure rolls back SQL and ledger additions together. No business/control table is excluded from verification.

This is intentionally a narrow path for reviewed schema-only SQL. It rejects common transaction escapes, sequence mutations, procedures and new functions outside the exact-version and SHA-256 allowlist. The allowlist covers the analytics v2 foundation, metric definitions and collector snapshot migrations. Changed bytes fail the check even if the filename is unchanged. Existing business/control rows must still match the backup fingerprint, and new tables must be explicitly listed and empty. Table fingerprints do not prove every schema property, sequence or external side effect is unchanged. Uploading YouTube data and activating its writer require separate verification.

The `staging.ts production-migrate` entry point additionally requires:

- Explicit `ALLOW_PRODUCTION_MIGRATION=1`, scheduler off and `PRODUCTION_MIGRATION_APPROVAL_FILE`.
- A local backup with matching archive hash, timestamp no older than one hour, and exact baseline inventory.
- An independent `schema-only-migration` approval binding reviewer/validity window, release SHA, backup hash, ordered migrations, allowed new tables and actual host/port/database/PostgreSQL system identifier.
- Verified TLS and matching identity on a connection opened read-only. Only then can it switch that connection to write mode. Approval expiry is checked again inside the transaction before commit.

The approval JSON has `schemaVersion:1`, `status:operator-approved`, `environment:production`, `operation:schema-only-migration`, `reviewer`, `approvedAt`, `expiresAt`, `releaseSha`, `backupSha256`, `target:{host,port,database,instanceIdentity}`, `migrations:[{version,checksum}]`, and `newEmptyTables:[schema.table]`. It does not reuse or grant v2 runtime/provider approval. The database role must be permitted to read `pg_control_system()`; a permission failure stops before writes. Provider-managed identity/TLS compatibility and the complete entry point have not been tested against production. Never copy a local staging identity into this record.

## Local evidence

- Full backend regression: **193/193**, including migration approval/rollback, payload mutation, deployment lock, unhealthy rollback and release SHA health cases. TypeScript build passed.
- Artifact tests use real tar archives, digests, filesystem pointers and retained previous releases; npm, PM2 and health execution are injected test doubles. No claim of an actual Linux/PM2 deployment rehearsal.
- Windows PostgreSQL 18 rehearsal: fresh named run `release-guards-20261216`, loopback port 55438, restored from the existing local verified backup. Applied only `20261216020000_legacy_observation_revisions.sql` and its approved empty table. Existing business/control rows and old ledger entries were unchanged. Replay was idempotent; a deliberately mutating next migration rolled back completely.
- An actual local artifact was built from clean committed runtime sources at `e2dca07debc8366e4c58c036af63fcb8968fbf60`: 70 payload files, six ordered migrations; archive hash `44e4093d8565dd8a541a82e7d2637c69e3e8d2966cd76b70dc65fb34e6681d7c`. Standalone digest verification and safe extraction/file verification passed. This was not activated or deployed and is not a production approval.
- The owned PostgreSQL cluster was stopped after rehearsal. Private report: `.local/staging-runs/release-guards-20261216/release-guards-report.json`; test log: `.local/release-guards-tests.log`.
- Workflow YAML and all Bash run blocks passed local syntax checks. No GitHub Actions run, environment approval or server bootstrap was performed. Production-v2 offline operational gates intentionally remain blocked.

Next work is the production runtime/reader binding and operational monitoring/data rollback gates on staging, then an explicitly approved production preparation window. Building a custom TikTok collector remains a separate later experiment.
