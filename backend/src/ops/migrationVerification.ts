import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { DatabaseQuery } from '../config/db';
import { inventory, verifyInventory, tableIdentity, tableSql, type Inventory } from '../multiplatform/backup';
import { applyMigrations } from '../services/migrations';
export type MigrationEntry = {
    version: string;
    checksum: string;
};
const manifestTools = require('../../../.github/scripts/verify-release-manifest.cjs') as {
    readMigrationManifest: (directory: string) => MigrationEntry[];
    validateMigrationManifest: (rows: unknown) => void;
};
export const readMigrationManifest = manifestTools.readMigrationManifest;

// These immutable migrations define analytics_v2 triggers and metric validators.
// A modified body or a function in any other file still fails the schema-only gate.
const reviewedFunctionMigrations = new Map([
    ['20261216000000_multiplatform_foundation.sql', 'e2e3253593b38c5ed8027a390bdfc88b16c935895635bfab33a2be10ea98d92d'],
    ['20261216010000_metric_definitions.sql', '3b7151e11f2109b2f6f0e80764657bb49cfffeeaf22deaf14c638c579c24b593'],
    ['20261220000000_collector_snapshots.sql', 'e54d62f96d808633ead9f99ce838537729558b2b32c1758a9d0dc953fe9f370b'],
]);
export interface MigrationVerificationOptions {
    baseline: Inventory;
    directory: string;
    approvedMigrations: MigrationEntry[];
    approvedNewTables?: string[];
    assertAuthorized?: () => void;
}
export interface MigrationVerificationReport {
    businessDataUnchanged: true;
    applied: string[];
    ledgerAdded: MigrationEntry[];
    newEmptyTables: string[];
}
/** Pinned connection, approved immutable backup inventory, scheduler/writers off. No exceptions for business/control rows. */
export async function applyVerifiedMigrations(query: DatabaseQuery, options: MigrationVerificationOptions): Promise<MigrationVerificationReport> {
    const approved = structuredClone(options.approvedMigrations), baseline = structuredClone(options.baseline);
    manifestTools.validateMigrationManifest(approved);
    if (JSON.stringify(readMigrationManifest(options.directory)) !== JSON.stringify(approved))
        throw Error('APPROVED_MIGRATIONS_MISMATCH');
    const ledgerName = 'public.app_schema_migrations';
    const beforeNames = baseline.tables.map(table => tableIdentity(table.name));
    if (!beforeNames.length || new Set(beforeNames).size !== beforeNames.length)
        throw Error('INVALID_MIGRATION_BASELINE');
    const newTables = (options.approvedNewTables ?? []).map(tableIdentity).sort();
    if (new Set(newTables).size !== newTables.length || newTables.some(name => beforeNames.includes(name) || name === ledgerName))
        throw Error('INVALID_NEW_TABLE_APPROVAL');
    const getLedger = async () => (await query<{
        version: string;
        checksum: string;
        applied_at: unknown;
    }>('SELECT * FROM public.app_schema_migrations ORDER BY version')).rows;
    let beforeLedger: Awaited<ReturnType<typeof getLedger>> = [], added: MigrationEntry[] = [];
    const applied = await applyMigrations(query, options.directory, {
        before: async () => {
            options.assertAuthorized?.();
            await query(`LOCK TABLE ${baseline.tables.map(table => tableSql(table.name)).join(',')} IN SHARE MODE`);
            verifyInventory(baseline, await inventory(query), true);
            if (beforeNames.includes(ledgerName))
                beforeLedger = await getLedger();
            if (beforeLedger.length > approved.length || beforeLedger.some((row, index) => row.version !== approved[index].version || row.checksum !== approved[index].checksum))
                throw Error('UNAPPROVED_EXISTING_MIGRATION');
            added = approved.slice(beforeLedger.length);
            for (const migration of added)
                assertTransactionalMigration(fs.readFileSync(path.join(options.directory, migration.version), 'utf8'), migration);
        },
        after: async (_query, appliedFiles) => {
            const after = await inventory(query), afterNames = after.tables.map(table => tableIdentity(table.name));
            const expectedNames = [...new Set([...beforeNames, ledgerName, ...newTables])].sort();
            if (JSON.stringify(afterNames.slice().sort()) !== JSON.stringify(expectedNames))
                throw Error('UNAPPROVED_TABLE_CHANGE');
            verifyInventory({ tables: baseline.tables.filter(table => tableIdentity(table.name) !== ledgerName) }, after);
            for (const name of newTables)
                if (after.tables.find(table => tableIdentity(table.name) === name)?.rows !== 0)
                    throw Error('UNAPPROVED_NEW_TABLE_DATA');
            const ledger = await getLedger();
            if (ledger.length !== approved.length || ledger.some((row, index) => row.version !== approved[index].version || row.checksum !== approved[index].checksum || Object.keys(row).sort().join(',') !== 'applied_at,checksum,version'))
                throw Error('UNAPPROVED_LEDGER_CHANGE');
            if (JSON.stringify(ledger.slice(0, beforeLedger.length)) !== JSON.stringify(beforeLedger))
                throw Error('EXISTING_LEDGER_CHANGED');
            if (JSON.stringify(appliedFiles) !== JSON.stringify(added.map(row => row.version)))
                throw Error('UNAPPROVED_LEDGER_DELTA');
            options.assertAuthorized?.();
        },
    });
    return { businessDataUnchanged: true, applied, ledgerAdded: added, newEmptyTables: newTables };
}
/** Conservative guard for this schema-only path; SQL is still a reviewed, trusted artifact. */
export function assertTransactionalMigration(sql: string, migration?: MigrationEntry) {
    const scrubbed = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([a-zA-Z_][a-zA-Z0-9_]*)?\$[\s\S]*?\$\1\$/g, ' ');
    const definesFunction = /(?:^|;)\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i.test(scrubbed);
    const approvedFunction = definesFunction && migration?.checksum &&
        migration.checksum === reviewedFunctionMigrations.get(migration.version) &&
        createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex') === migration.checksum;
    if (definesFunction && !approvedFunction ||
        /(?:^|;)\s*(?:BEGIN\b|START\s+TRANSACTION\b|COMMIT\b|END\b|ROLLBACK\b|SAVEPOINT\b|RELEASE\b|PREPARE\b|VACUUM\b|DO\b|CALL\b|COPY\b|ALTER\s+SYSTEM\b|CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\b)/i.test(scrubbed) ||
        /\b(?:setval|nextval|dblink_exec|lo_export|pg_terminate_backend|pg_advisory_lock)\s*\(/i.test(sql))
        throw Error('NONTRANSACTIONAL_MIGRATION_NOT_APPROVED');
}
