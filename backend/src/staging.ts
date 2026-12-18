import fs from 'fs';
import { inventory, verifyInventory, tableSql, tableIdentity, type Inventory, purgeExpiredRestoredData } from './multiplatform/backup';
import { openVerifiedStage } from './multiplatform/stagingContext';
import path from 'path';
import { createHash, randomBytes } from 'crypto';
import { spawn } from 'child_process';
import { Pool } from 'pg';
import dotenv from 'dotenv';
import axios from 'axios';
import type { Database, DatabaseQuery } from './config/db';
import { SyncStore } from './services/syncStore';
import { SyncService } from './services/syncService';
import { TikwmProvider } from './services/tiktokApi';
import { readSyncConfig } from './services/syncConfig';
import { applyMigrations } from './services/migrations';
import {applyVerifiedMigrations} from './ops/migrationVerification';
import {validateMigrationApproval} from './ops/migrationApproval';
import {verifyBackupForRestore} from './ops/backupLifecycle';
import { RateLimiter } from './services/security';
import { followImage, imageHosts } from './services/imageProxy';
import { resolveStagePaths, validateStageState, stagePort } from './multiplatform/stagingPaths';

dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const root = path.resolve(__dirname, '../..');
const runId = process.env.STAGING_RUN_ID;
const { local, stageRoot, stateFile, backupPointer } = resolveStagePaths(root, runId);
const bin = process.env.POSTGRES_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const quote = (value: string) => '"' + value.replace(/"/g, '""') + '"';
const json = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8'));
interface Backup extends Inventory { archive: string; sha256: string; createdAt: string; scope: string; sourceVersion: string; expiresAt?:string;reviewer?:string }
interface Stage { database: string; password: string; port: number; data: string; backupSha256: string }

function insideLocal(file: string) {
    const resolved = path.resolve(file);
    if (!resolved.startsWith(local + path.sep)) throw new Error('Artifact path must remain inside .local');
    return resolved;
}

async function command(executable: string, args: string[], env = process.env): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(path.join(bin, executable + '.exe'), args, { env, windowsHide: true, cwd: root });
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        // PostgreSQL's daemon can inherit Windows pipe handles; pg_ctl completion uses process exit.
        child.on(executable === 'pg_ctl' ? 'exit' : 'close', code => {
            if (executable === 'pg_ctl') { child.stdout.destroy(); child.stderr.destroy(); }
            code === 0 ? resolve(stdout) : reject(new Error(`${executable} failed (${code}): ${stderr.slice(-1500)}`));
        });
    });
}

function connectionEnv(url: string) {
    const source = new URL(url);
    const parent = { ...process.env };
    for (const key of ['PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGPASSFILE']) delete parent[key];
    return { ...parent, PGHOST: source.hostname, PGPORT: source.port || '5432', PGUSER: decodeURIComponent(source.username),
        PGPASSWORD: decodeURIComponent(source.password), PGDATABASE: decodeURIComponent(source.pathname.slice(1)),
        PGSSLMODE: source.searchParams.get('sslmode') || 'prefer', PGCONNECT_TIMEOUT: '15' };
}

function stagePool(state: Stage, database = state.database) {
    validateStageState(state, resolveStagePaths(root, runId), runId);
    if (process.env.DATABASE_URL) {
        const source = new URL(process.env.DATABASE_URL);
        if (['localhost', '127.0.0.1', '[::1]'].includes(source.hostname) && Number(source.port || 5432) === state.port) throw new Error('Staging cluster must differ from source');
    }
    return new Pool({ host: '127.0.0.1', port: state.port, user: 'tiktok_staging', password: state.password, database, connectionTimeoutMillis: 10000 });
}

async function backup(updateStagingPointer = true) {
    if (!process.env.DATABASE_URL) throw new Error('Missing source DATABASE_URL');
    fs.mkdirSync(local, { recursive: true });
    const directory = path.join(local, 'backups', new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(3).toString('hex'));
    fs.mkdirSync(directory, { recursive: true });
    const archive = path.join(directory, 'application.dump');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c default_transaction_read_only=on', connectionTimeoutMillis: 15000 });
    try {
        const client = await pool.connect();
        try {
            await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout = '120s'");
            const version = String((await client.query('SHOW server_version')).rows[0].server_version);
            const installed = await command('pg_dump', ['--version']);
            if (Number(installed.match(/PostgreSQL\) (\d+)/)?.[1] ?? 0) < Number(version.split('.')[0])) throw new Error('pg_dump must be at least the source server version');
            const snapshot = String((await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id);
            console.log('Reading source inventory in a read-only consistent snapshot');
            const counts = await inventory(client.query.bind(client));
            await command('pg_dump', ['--format=custom', '--schema=public', '--schema=analytics_v2', '--no-owner', '--no-acl', '--no-tablespaces', '--lock-wait-timeout=15s', '--snapshot=' + snapshot, '--file=' + archive],
                { ...connectionEnv(process.env.DATABASE_URL), PGOPTIONS: '-c default_transaction_read_only=on' });
            await client.query('ROLLBACK');
            const manifest: Backup = { ...counts, archive: path.relative(root, archive), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
                createdAt: new Date().toISOString(), sourceVersion: version, scope: 'public and analytics_v2 schemas: application tables, schema and sequences; excludes Supabase auth/storage/roles' };
            json(path.join(directory, 'manifest.json'), manifest);
            if (updateStagingPointer) fs.mkdirSync(path.dirname(backupPointer), { recursive: true });
            json(updateStagingPointer ? backupPointer : path.join(local, 'production-backup.json'), manifest);
            console.log(JSON.stringify({ backup: manifest.archive, sha256: manifest.sha256, tables: counts.tables.map(({ name, rows }) => ({ name, rows })) }));
        } finally { client.release(); }
    } finally { await pool.end(); }
}

async function prepare() {
    const manifest = read<Backup>(backupPointer);
    const archive = insideLocal(path.join(root, manifest.archive));
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== manifest.sha256) throw new Error('Backup checksum mismatch');
    fs.mkdirSync(stageRoot, { recursive: true });
    let state: Stage;
    if (fs.existsSync(stateFile)) {
        state = read<Stage>(stateFile);
        if (state.backupSha256 !== manifest.sha256) throw new Error('Existing staging cluster belongs to a different backup');
        if (fs.existsSync(path.join(stageRoot, 'restore-report.json'))) throw new Error('Staging restore already verified; refusing to overwrite it');
        console.log('Resuming preparation of the previously initialized isolated cluster');
    } else {
        state = { database: 'tiktok_stage_' + Date.now().toString() + '_' + randomBytes(3).toString('hex'), password: randomBytes(32).toString('hex'), port: stagePort(runId, process.env.STAGING_PORT), data: path.join(stageRoot, 'data'), backupSha256: manifest.sha256 };
        const pwfile = path.join(stageRoot, 'init-password');
        fs.writeFileSync(pwfile, state.password);
        try {
            console.log(`Initializing isolated PostgreSQL on loopback port ${state.port}`);
            await command('initdb', ['--pgdata=' + state.data, '--username=tiktok_staging', '--pwfile=' + pwfile, '--auth-host=scram-sha-256', '--auth-local=scram-sha-256', '--encoding=UTF8', '--no-locale']);
        } finally { fs.unlinkSync(pwfile); }
        json(stateFile, state);
        await command('pg_ctl', ['-D', state.data, '-l', path.join(stageRoot, 'server.log'), '-o', `-h 127.0.0.1 -p ${state.port}`, '-w', 'start']);
    }
    const admin = stagePool(state, 'postgres');
    try {
        const existing = await admin.query('SELECT datname FROM pg_database WHERE datname=$1', [state.database]);
        if (existing.rows.length) throw new Error('Target staging database already exists; refusing to overwrite it');
        await admin.query(`CREATE DATABASE ${quote(state.database)} TEMPLATE template0`);
    }
    finally { await admin.end(); }
    const pool = stagePool(state);
    try {
        const tables = await pool.query("SELECT COUNT(*)::int AS n FROM pg_tables WHERE schemaname='public'");
        if (tables.rows[0].n !== 0) throw new Error('New staging database is not empty');
        const toc = await command('pg_restore', ['--list', archive]);
        if (/SCHEMA - public\b/.test(toc)) await pool.query('DROP SCHEMA public');
        console.log('Restoring application backup into the newly created local database');
        const env = { ...connectionEnv(`postgresql://tiktok_staging:${state.password}@127.0.0.1:${state.port}/${state.database}`), PGSSLMODE: 'disable', PGHOSTADDR: '127.0.0.1' };
        await command('pg_restore', ['--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', '--no-tablespaces', '--dbname=' + state.database, archive], env);
        verifyInventory(manifest, await inventory(pool.query.bind(pool)), true);
        const hasV2 = manifest.tables.some(table => tableIdentity(table.name).startsWith('analytics_v2.'));
        if (hasV2) {
            const client = await pool.connect();
            try { await purgeExpiredRestoredData(client.query.bind(client)); } finally { client.release(); }
        }
        json(path.join(stageRoot, 'restore-report.json'), { verifiedAt: new Date().toISOString(), database: state.database, backupSha256: manifest.sha256, exactTableVerification: true, prePurgeExactTableVerification: true, retentionPurgedBeforeReaders: hasV2, readerEnabled: false, tables: manifest.tables.map(({ name, rows }) => ({ name, rows })) });
        fs.writeFileSync(path.join(stageRoot, '.env.staging'), `STAGING_DATABASE_URL=postgresql://tiktok_staging:${state.password}@127.0.0.1:${state.port}/${state.database}\nSYNC_SCHEDULER_MODE=off\n`);
        console.log('Restore verified: row counts and full-table fingerprints match the source snapshot');
    } finally { await pool.end(); }
}

async function migrate() {
    const state = read<Stage>(stateFile), pool = stagePool(state);
    try {
        const before = await inventory(pool.query.bind(pool));
        const client = await pool.connect();
        let applied: string[];
        try {
            applied = await applyMigrations(client.query.bind(client));
        }
        finally { client.release(); }
        const after = await inventory(pool.query.bind(pool));
        verifyInventory({ tables: before.tables.filter(table => tableIdentity(table.name) !== 'public.app_schema_migrations') }, after);
        for (const name of ['channel_sync_state', 'sync_runs']) if (!after.tables.some(table => tableIdentity(table.name) === 'public.' + name)) throw new Error('Sync tables were not created');
        const report = { verifiedAt: new Date().toISOString(), applied, originalTablesUnchanged: true, before, after };
        json(path.join(stageRoot, applied.length ? 'migration-report.json' : 'migration-replay-report.json'), report);
        console.log(JSON.stringify({ applied, originalTablesUnchanged: true, syncSchemaReady: true }));
    } finally { await pool.end(); }
}

async function liveSync() {
    const state = read<Stage>(stateFile), pool = stagePool(state);
    const database: Database = {
        query: (text, params) => pool.query(text, params),
        transaction: async work => {
            const client = await pool.connect();
            try { await client.query('BEGIN'); const result = await work((text, params) => client.query(text, params)); await client.query('COMMIT'); return result; }
            catch (error) { await client.query('ROLLBACK'); throw error; }
            finally { client.release(); }
        },
    };
    const config = { ...readSyncConfig(), schedulerMode: 'off' as const, olderPages: 1, backfillPages: 1, delayMs: 1500 };
    const observations: { endpoint: string; status: number | null; quota: Record<string, string>; providerCode?: string; responseKeys: string[]; dataKeys: string[] }[] = [];
    const upstream = axios.create({ baseURL: `https://${process.env.RAPIDAPI_HOST}`, timeout: 15000,
        headers: { 'X-RapidAPI-Key': process.env.RAPIDAPI_KEY, 'X-RapidAPI-Host': process.env.RAPIDAPI_HOST } });
    const observe = (response: import('axios').AxiosResponse) => {
        const quota: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers)) if (/^x-ratelimit-/i.test(key) && /^[\d.\s-]+$/.test(String(value))) quota[key] = String(value);
        const payload = response.data && typeof response.data === 'object' ? response.data : {};
        observations.push({ endpoint: response.config.url?.split('?')[0] ?? '', status: response.status, quota,
            providerCode: payload.code === undefined ? undefined : String(payload.code).slice(0, 30), responseKeys: Object.keys(payload),
            dataKeys: payload.data && typeof payload.data === 'object' ? Object.keys(payload.data) : [] });
    };
    upstream.interceptors.response.use(response => { observe(response); return response; }, error => {
        if (axios.isAxiosError(error) && error.response) observe(error.response);
        return Promise.reject(error);
    });
    const service = new SyncService(new SyncStore(database), new TikwmProvider(upstream), config);
    try {
        const before = await inventory(pool.query.bind(pool));
        console.log('Live staging sync: jjayallday, max 3 API requests per run; scheduler off');
        const first = await service.run('jjayallday', 'manual', 'rotating');
        console.log(JSON.stringify({ phase: 'first-run', run: first.run }));
        let second = null;
        const status = await service.status('jjayallday');
        if (first.run?.status === 'succeeded' && status.olderScanPending) {
            console.log('Checking continuation from the saved older-video cursor (max 3 additional requests)');
            second = await service.run('jjayallday', 'backfill', 'backfill');
            console.log(JSON.stringify({ phase: 'continuation-run', run: second.run }));
        }
        const after = await inventory(pool.query.bind(pool));
        const finalStatus = await service.status('jjayallday');
        const report = { verifiedAt: new Date().toISOString(), username: 'jjayallday', target: 'isolated local PostgreSQL only',
            first: first.run, continuation: second?.run ?? null,
            apiRequestsAttempted: (first.run?.api_requests ?? 0) + (second?.run?.api_requests ?? 0),
            before, after, finalStatus, upstreamObservations: observations };
        json(path.join(stageRoot, 'live-sync-report.json'), report);
        console.log(JSON.stringify({ apiRequestsAttempted: report.apiRequestsAttempted, upstreamObservations: observations }));
        if (first.run?.status !== 'succeeded' || second && second.run?.status !== 'succeeded') process.exitCode = 1;
    } finally { await pool.end(); }
}

async function stop() {
    const state = read<Stage>(stateFile);
    await stagePool(state).end(); // Validate the target before controlling its process.
    await command('pg_ctl', ['-D', state.data, '-m', 'fast', '-w', 'stop']);
    console.log('Isolated staging PostgreSQL stopped; backup and restored data retained');
}

async function start() {
    const state = read<Stage>(stateFile);
    await stagePool(state).end();
    await command('pg_ctl', ['-D', state.data, '-l', path.join(stageRoot, 'server.log'), '-o', `-h 127.0.0.1 -p ${state.port}`, '-w', 'start']);
    console.log('Isolated staging PostgreSQL started; automatic scheduling remains off in the staging harness');
}

async function productionMigrate() {
    if (process.env.ALLOW_PRODUCTION_MIGRATION !== '1' || !process.env.PRODUCTION_MIGRATION_APPROVAL_FILE)
        throw Error('PRODUCTION_MIGRATION_APPROVAL_REQUIRED');
    if (!process.env.DATABASE_URL || process.env.SYNC_SCHEDULER_MODE !== 'off')
        throw Error('PRODUCTION_MIGRATION_MAINTENANCE_REQUIRED');
    const manifest = read<Backup>(path.join(local, 'production-backup.json'));
    const archive = insideLocal(path.join(root, manifest.archive));
    insideLocal(fs.realpathSync(archive));
    const age = Date.now() - new Date(manifest.createdAt).getTime();
    if (!Number.isFinite(age) || age < 0 || age > 3600000)
        throw Error('PRODUCTION_BACKUP_EXPIRED');
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== manifest.sha256)
        throw Error('PRODUCTION_BACKUP_MISMATCH');
    const record = read<unknown>(process.env.PRODUCTION_MIGRATION_APPROVAL_FILE);
    const expected = { databaseUrl: process.env.DATABASE_URL, releaseSha: process.env.RELEASE_SHA ?? '', backupSha256: manifest.sha256 };
    const approval = validateMigrationApproval(record, expected);
    const url = new URL(process.env.DATABASE_URL);
    url.search = '';
    const pool = new Pool({ connectionString: url.toString(), ssl: { rejectUnauthorized: true, servername: url.hostname }, options: '-c default_transaction_read_only=on', connectionTimeoutMillis: 15000 });
    try {
        const client = await pool.connect();
        try {
            const socket = (client as any).connection?.stream;
            if (socket?.encrypted !== true || socket.authorized !== true)
                throw Error('PRODUCTION_MIGRATION_TLS_UNVERIFIED');
            const identity = (await client.query(`SELECT current_database() AS database,(SELECT system_identifier::text FROM pg_control_system()) AS instance`)).rows[0];
            if (identity?.database !== approval.target.database || identity?.instance !== approval.target.instanceIdentity)
                throw Error('PRODUCTION_MIGRATION_IDENTITY_MISMATCH');
            validateMigrationApproval(record, expected);
            await client.query('SET default_transaction_read_only=off');
            const report = await applyVerifiedMigrations(client.query.bind(client), { baseline: manifest, directory: path.join(root, 'backend/supabase/migrations'), approvedMigrations: approval.migrations, approvedNewTables: approval.newEmptyTables, assertAuthorized: () => { validateMigrationApproval(record, expected); } });
            json(path.join(local, 'production-migration-report.json'), { completedAt: new Date().toISOString(), ...report, backupSha256: manifest.sha256, automaticJobsStarted: false, deploymentPerformed: false });
            console.log(JSON.stringify({ ...report, automaticJobsStarted: false, deploymentPerformed: false }));
        }
        finally {
            client.release();
        }
    }
    finally {
        await pool.end();
    }
}

async function securityCheck() {
    const state = read<Stage>(stateFile), pool = stagePool(state);
    try {
        const query: DatabaseQuery = (text, params) => pool.query(text, params);
        const identity = 'staging-check-' + randomBytes(12).toString('hex');
        const first = await new RateLimiter(query).consume('staging', identity, 1, 60);
        const second = await new RateLimiter(query).consume('staging', identity, 1, 60);
        if (!first.allowed || second.allowed) throw new Error('Shared PostgreSQL rate limit check failed');
        const images = await pool.query(`SELECT v.cover_url FROM videos v JOIN video_stats s ON s.video_id=v.id
            WHERE v.cover_url IS NOT NULL AND v.cover_url<>'' ORDER BY s.fetched_at DESC LIMIT 1`);
        let imageStatus: number | null = null;
        if (images.rows.length) {
            const image = await followImage(images.rows[0].cover_url, imageHosts());
            imageStatus = image.status;
            if (image.status !== 200 || !String(image.headers['content-type']).startsWith('image/')) throw new Error('Allowed CDN image download check failed');
        }
        const report = { checkedAt: new Date().toISOString(), sharedDatabaseRateLimit: true, allowedImageStatus: imageStatus, rapidApiRequests: 0 };
        json(path.join(stageRoot, 'security-check-report.json'), report);
        console.log(JSON.stringify(report));
    } finally { await pool.end(); }
}

async function verify() {
    if (!process.env.DATABASE_URL) throw new Error('Missing source DATABASE_URL');
    const manifest = read<Backup>(backupPointer), state = read<Stage>(stateFile);
    const restored = read<{ backupSha256: string; exactTableVerification: boolean }>(path.join(stageRoot, 'restore-report.json'));
    if (state.backupSha256 !== manifest.sha256 || restored.backupSha256 !== manifest.sha256 || !restored.exactTableVerification) throw new Error('Backup and verified staging restore must match');
    const source = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c default_transaction_read_only=on', connectionTimeoutMillis: 15000 });
    const target = stagePool(state);
    try {
        const sourceClient = await source.connect();
        let sourceNow: Inventory;
        try {
            await sourceClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            sourceNow = await inventory(sourceClient.query.bind(sourceClient));
            await sourceClient.query('ROLLBACK');
        } finally { sourceClient.release(); }
        const sourceUnchanged = JSON.stringify(sourceNow.tables) === JSON.stringify(manifest.tables);
        const history = await target.query(`SELECT id,status,videos_processed,pages_processed,api_requests,started_at,finished_at,error_code FROM sync_runs ORDER BY started_at`);
        const successful = history.rows.filter(row => row.status === 'succeeded');
        if (successful.length < 2) throw new Error('Two successful live staging runs are required');
        const first = successful[0], second = successful[1];
        const postedRanges = await target.query(`
            WITH measured AS (
                SELECT r.id,v.video_id,v.posted_at FROM sync_runs r JOIN video_stats s ON s.fetched_at BETWEEN r.started_at AND r.finished_at
                JOIN videos v ON v.id=s.video_id WHERE r.id=ANY($1::uuid[])
            ), new_in_second AS (
                SELECT * FROM measured WHERE id=$2 AND video_id NOT IN (SELECT video_id FROM measured WHERE id=$3)
            ) SELECT COUNT(DISTINCT video_id)::int AS additional_distinct_clips,MIN(posted_at) AS oldest_post,MAX(posted_at) AS newest_post FROM new_in_second`,
            [[first.id, second.id], second.id, first.id]);
        if (postedRanges.rows[0].additional_distinct_clips < 1) throw new Error('Continuation did not reach any additional clips');
        const live = read<{ upstreamObservations: { quota: Record<string, string> }[] }>(path.join(stageRoot, 'live-sync-report.json'));
        const report = { verifiedAt: new Date().toISOString(), backup: manifest.archive, backupSha256: manifest.sha256,
            applicationRestoreVerified: true, sourceTablesUnchangedSinceBackup: sourceUnchanged,
            sourceTables: sourceNow.tables.map(({ name, rows }) => ({ name, rows })), stagingTables: (await inventory(target.query.bind(target))).tables.map(({ name, rows }) => ({ name, rows })),
            successfulRuns: successful.length, history: history.rows, continuationEvidence: postedRanges.rows[0],
            syncApiRequests: history.rows.reduce((sum, row) => sum + row.api_requests, 0),
            capturedDiagnosticRequests: fs.existsSync(path.join(stageRoot, 'posts-diagnostic.json')) ? 1 : 0,
            lastReportedQuota: live.upstreamObservations.at(-1)?.quota ?? {}, schedulerMode: 'off', sourceWritesPerformed: false };
        json(path.join(stageRoot, 'verification-report.json'), report);
        console.log(JSON.stringify(report));
    } finally { await source.end(); await target.end(); }
}

// Rehearsal artifacts never replace the original verified stage or its backup pointer.
const rehearsalPointer = path.join(stageRoot, 'rehearsal-backup.json');
async function stageBackup() {
    const ttl=Number(process.env.STAGING_BACKUP_TTL_SECONDS),reviewer=process.env.STAGING_BACKUP_REVIEWER;
    if(!Number.isInteger(ttl)||ttl<1||ttl>86400||!reviewer?.trim())throw Error('STAGING_BACKUP_LIFETIME_REQUIRED');
    const stage = await openVerifiedStage(root, { runId });
    const state = read<Stage>(stateFile);
    try {
        await stage.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const snapshot = String((await stage.query<{ id: string }>('SELECT pg_export_snapshot() AS id')).rows[0].id);
        const counts = await inventory(stage.query);
        const directory = path.join(stageRoot, 'backups', Date.now() + '-' + randomBytes(6).toString('hex'));
        fs.mkdirSync(directory, { recursive: true });
        const archive = path.join(directory, 'application.dump');
        const version = String((await stage.query<{ server_version: string }>('SHOW server_version')).rows[0].server_version);
        await command('pg_dump', ['--format=custom', '--schema=public', '--schema=analytics_v2', '--no-owner', '--no-acl', '--no-tablespaces', '--snapshot=' + snapshot, '--file=' + archive],
            { ...connectionEnv(`postgresql://tiktok_staging:${state.password}@127.0.0.1:${state.port}/${state.database}`), PGSSLMODE: 'disable', PGHOSTADDR: '127.0.0.1', PGOPTIONS: '-c default_transaction_read_only=on' });
        await stage.query('ROLLBACK');
        const manifest: Backup = { ...counts, archive: path.relative(root, archive), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), createdAt: new Date().toISOString(), scope: 'local staging public and analytics_v2', sourceVersion: version };
        manifest.expiresAt=new Date(Date.now()+ttl*1000).toISOString();manifest.reviewer=reviewer;
        json(path.join(directory, 'manifest.json'), manifest);
        json(rehearsalPointer, manifest);
        console.log(JSON.stringify({ backup: manifest.archive, sha256: manifest.sha256, tables: manifest.tables }));
    } finally { await stage.close(); }
}
async function stageRestoreBackup() {
    const approved=read<Backup>(rehearsalPointer);
    verifyBackupForRestore(root,{...approved,expiresAt:approved.expiresAt??'',reviewer:approved.reviewer??''});
    const stage = await openVerifiedStage(root, { runId });
    await stage.close();
    const state = read<Stage>(stateFile), manifest = read<Backup>(rehearsalPointer);
    const archive = insideLocal(path.resolve(root, manifest.archive));
    insideLocal(fs.realpathSync(archive));
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== manifest.sha256) throw new Error('Rehearsal backup checksum mismatch');
    const database = 'tiktok_rehearsal_' + Date.now() + '_' + randomBytes(6).toString('hex');
    const admin = stagePool(state, 'postgres');
    try { await admin.query(`CREATE DATABASE ${quote(database)} TEMPLATE template0`); } finally { await admin.end(); }
    const pool = stagePool(state, database);
    try {
        const toc = await command('pg_restore', ['--list', archive]);
        if (/SCHEMA - public\b/.test(toc)) await pool.query('DROP SCHEMA public');
        await command('pg_restore', ['--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', '--no-tablespaces', '--dbname=' + database, archive],
            { ...connectionEnv(`postgresql://tiktok_staging:${state.password}@127.0.0.1:${state.port}/${database}`), PGSSLMODE: 'disable', PGHOSTADDR: '127.0.0.1' });
        verifyInventory(manifest, await inventory(pool.query.bind(pool)), true);
        const invalid = await pool.query(`SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','analytics_v2') AND c.contype IN ('f','c') AND NOT c.convalidated`);
        if (invalid.rows.length) throw new Error('Restored constraints are not validated');
        const client = await pool.connect();
        try { await purgeExpiredRestoredData(client.query.bind(client)); } finally { client.release(); }
        json(path.join(stageRoot, database + '-restore-report.json'), { database, backupSha256: manifest.sha256, verifiedAt: new Date().toISOString(), exactTableVerification: true, constraintsValidated: true, prePurgeExactTableVerification: true, retentionPurgedBeforeReaders: true, readerEnabled: false, tables: manifest.tables });
        console.log(JSON.stringify({ database, exactTableVerification: true, constraintsValidated: true, retentionPurgedBeforeReaders: true, readerEnabled: false }));
    } finally { await pool.end(); }
}

const actions: Record<string, () => Promise<void>> = { 'stage-backup': stageBackup, 'stage-restore-backup': stageRestoreBackup, backup, prepare, migrate, sync: liveSync, verify, start, stop,
    'production-backup': () => backup(false), 'production-migrate': productionMigrate, 'security-check': securityCheck };
const action = actions[process.argv[2]];
if (!action) throw new Error('Usage: staging.ts backup|prepare|migrate|sync|verify|start|stop|stage-backup|stage-restore-backup|production-backup|production-migrate');
action().catch(error => {
    let message = error instanceof Error ? error.message : 'Staging operation failed';
    for (const secret of [process.env.DATABASE_URL, process.env.RAPIDAPI_KEY, process.env.DATABASE_URL ? decodeURIComponent(new URL(process.env.DATABASE_URL).password) : null]) {
        if (secret) message = message.split(secret).join('[redacted]');
    }
    console.error(message);
    process.exitCode = 1;
});
