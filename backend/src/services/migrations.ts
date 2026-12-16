import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { DatabaseQuery } from '../config/db';

export async function applyMigrations(query: DatabaseQuery, directory = path.resolve(__dirname, '../../supabase/migrations'),
    verify?: { before: (query: DatabaseQuery) => Promise<void>; after: (query: DatabaseQuery, applied: readonly string[]) => Promise<void> }) {
    const applied: string[] = [];
    await query('BEGIN');
    try {
        await query("SET LOCAL lock_timeout = '10s'");
        await query('SELECT pg_advisory_xact_lock(72613130)');
        await verify?.before(query);
        await query('CREATE TABLE IF NOT EXISTS app_schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
        // The first upgrade handles fresh and legacy databases; the historical migration remains immutable.
        const files = fs.readdirSync(directory).filter(name => name >= '20261213000000_' && name.endsWith('.sql')).sort();
        for (const file of files) {
            const sql = fs.readFileSync(path.join(directory, file), 'utf8').replace(/\r\n/g, '\n');
            const checksum = createHash('sha256').update(sql).digest('hex');
            const existing = await query<{ checksum: string }>('SELECT checksum FROM app_schema_migrations WHERE version=$1', [file]);
            if (existing.rows.length) {
                if (existing.rows[0].checksum !== checksum) throw new Error(`Applied migration was modified: ${file}`);
                continue;
            }
            await query(sql);
            await query('INSERT INTO app_schema_migrations(version, checksum) VALUES($1,$2)', [file, checksum]);
            applied.push(file);
        }
        await verify?.after(query, applied);
        await query('COMMIT');
        return applied;
    } catch (error) {
        await query('ROLLBACK');
        throw error;
    }
}
