import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../src/services/migrations';
import type { DatabaseQuery } from '../src/config/db';

// Match node-postgres simple-query behavior for whole SQL files; PGlite.query prepares single statements.
const pgQuery = (pg: PGlite) => (async (sql: string, params?: unknown[]) => params
    ? pg.query(sql, params)
    : (await pg.exec(sql)).at(-1) ?? { rows: [] }) as DatabaseQuery;

test('the shared migration runner creates a ledger and safely skips replay', async () => {
    const pg = new PGlite();
    const query = pgQuery(pg);
    try {
        const expected = fs.readdirSync(path.resolve(__dirname, '../supabase/migrations')).filter(name => name >= '20261213000000_' && name.endsWith('.sql')).sort();
        assert.deepEqual(await applyMigrations(query), expected);
        assert.deepEqual(await applyMigrations(query), []);
        assert.deepEqual((await pg.query('SELECT version FROM app_schema_migrations ORDER BY version')).rows.map(row => row.version), expected);
        assert.equal((await pg.query("SELECT to_regclass('public.sync_runs') AS name")).rows[0].name, 'sync_runs');
    } finally { await pg.close(); }
});

test('a failing migration rolls back the whole batch and applied files cannot change', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-migration-check-'));
    const first = path.join(directory, '20261213000000_first.sql');
    const second = path.join(directory, '20261213010000_second.sql');
    const pg = new PGlite();
    const query = pgQuery(pg);
    try {
        fs.writeFileSync(first, 'CREATE TABLE fixture(id INT);');
        fs.writeFileSync(second, 'INVALID SQL;');
        await assert.rejects(applyMigrations(query, directory));
        assert.equal((await pg.query("SELECT to_regclass('fixture') AS name")).rows[0].name, null);
        assert.equal((await pg.query("SELECT to_regclass('app_schema_migrations') AS name")).rows[0].name, null);
        fs.writeFileSync(second, 'INSERT INTO fixture VALUES(1);');
        await applyMigrations(query, directory);
        fs.writeFileSync(first, 'CREATE TABLE fixture(id BIGINT);');
        await assert.rejects(applyMigrations(query, directory), /Applied migration was modified/);
        assert.deepEqual((await pg.query('SELECT * FROM fixture')).rows, [{ id: 1 }]);
    } finally {
        await pg.close();
        fs.unlinkSync(first); fs.unlinkSync(second); fs.rmdirSync(directory);
    }
});

test('verification failure rolls back migrations before they can commit', async () => {
    const pg = new PGlite();
    try {
        await assert.rejects(applyMigrations(pgQuery(pg), undefined, { before: async () => {}, after: async () => { throw new Error('Data verification failed'); } }), /Data verification failed/);
        assert.equal((await pg.query("SELECT to_regclass('public.sync_runs') AS name")).rows[0].name, null);
        assert.equal((await pg.query("SELECT to_regclass('public.app_schema_migrations') AS name")).rows[0].name, null);
    } finally { await pg.close(); }
});
