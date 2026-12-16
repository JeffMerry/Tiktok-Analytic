import type { MigrationEntry } from './migrationVerification';
const { validateMigrationManifest } = require('../../../.github/scripts/verify-release-manifest.cjs') as {
    validateMigrationManifest: (value: unknown) => void;
};
export interface MigrationApproval {
    schemaVersion: 1;
    status: 'operator-approved';
    environment: 'production';
    operation: 'schema-only-migration';
    reviewer: string;
    approvedAt: string;
    expiresAt: string;
    releaseSha: string;
    backupSha256: string;
    target: {
        host: string;
        port: number;
        database: string;
        instanceIdentity: string;
    };
    migrations: MigrationEntry[];
    newEmptyTables: string[];
}
const stamp = (value: unknown) => { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))
    return NaN; const n = Date.parse(value); return Number.isFinite(n) && new Date(n).toISOString().slice(0, 19) === value.slice(0, 19) ? n : NaN; };
export function validateMigrationApproval(input: unknown, expected: {
    databaseUrl: string;
    releaseSha: string;
    backupSha256: string;
}, now = new Date()): MigrationApproval {
    const a = input as MigrationApproval;
    if (!Number.isFinite(now.getTime()))
        throw Error('MIGRATION_APPROVAL_EXPIRED');
    if (!a || a.schemaVersion !== 1 || a.status !== 'operator-approved' || a.environment !== 'production' || a.operation !== 'schema-only-migration' || typeof a.reviewer !== 'string' || !a.reviewer.trim())
        throw Error('MIGRATION_APPROVAL_REQUIRED');
    if (!Number.isFinite(stamp(a.approvedAt)) || !Number.isFinite(stamp(a.expiresAt)) || stamp(a.approvedAt) > now.getTime() || stamp(a.expiresAt) <= now.getTime() || stamp(a.expiresAt) <= stamp(a.approvedAt))
        throw Error('MIGRATION_APPROVAL_EXPIRED');
    if (!/^[a-f0-9]{40}$/.test(expected.releaseSha) || a.releaseSha !== expected.releaseSha || !/^[a-f0-9]{64}$/.test(a.backupSha256) || a.backupSha256 !== expected.backupSha256)
        throw Error('MIGRATION_RELEASE_MISMATCH');
    const target = a.target, url = new URL(expected.databaseUrl);
    if (!target || !['postgres:', 'postgresql:'].includes(url.protocol) || !target.host || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(target.host) || /(?:localhost|staging|stage|test|fixture|internal|invalid)/i.test(target.host) || target.host !== url.hostname || target.port !== Number(url.port || 5432) || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535 || !/^[a-zA-Z0-9_]+$/.test(target.database) || /(?:stage|test|fixture)/i.test(target.database) || target.database !== decodeURIComponent(url.pathname.slice(1)) || !/^\d{10,30}$/.test(target.instanceIdentity))
        throw Error('MIGRATION_TARGET_MISMATCH');
    validateMigrationManifest(a.migrations);
    if (!Array.isArray(a.newEmptyTables) || a.newEmptyTables.some(name => typeof name !== 'string'))
        throw Error('INVALID_NEW_TABLE_APPROVAL');
    return structuredClone(a);
}
