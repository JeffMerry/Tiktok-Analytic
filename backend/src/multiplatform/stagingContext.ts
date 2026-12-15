import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { Pool, PoolConfig, PoolClient } from 'pg';
import type { DatabaseQuery } from '../config/db';
import type { StageIdentity } from './contracts';
import { resolveStagePaths, validateStageState } from './stagingPaths';

type Options = { runId?: string; poolFactory?: (config: PoolConfig) => Pool };
export type VerifiedStage = { identity: StageIdentity; query: DatabaseQuery; close(): Promise<void> };

export async function openVerifiedStage(root: string, options: Options = {}): Promise<VerifiedStage> {
  let pool: Pool | undefined;
  let client: PoolClient | undefined;
  let checkpoint = 'local artifacts';
  try {
    const runId = options.runId ?? process.env.STAGING_RUN_ID;
    const paths = resolveStagePaths(root, runId);
    const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = validateStageState(read(paths.stateFile), paths, runId);
    const backup = read(paths.backupPointer), restore = read(paths.restoreReport);
    if (!backup || typeof backup.archive !== 'string' || backup.sha256 !== state.backupSha256 ||
      !restore || restore.backupSha256 !== state.backupSha256 || restore.database !== state.database || restore.exactTableVerification !== true) throw Error();
    const includesV2 = Array.isArray(restore.tables) && restore.tables.some((table: {name?: string})=>table.name?.startsWith('analytics_v2.'));
    if (includesV2 && restore.retentionPurgedBeforeReaders!==true) throw Error();
    const archive = path.resolve(root, backup.archive);
    const relative = path.relative(paths.local, archive);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error();
    // Check the resolved file as well, so symlinks cannot redirect archive reads outside .local.
    const realRelative = path.relative(fs.realpathSync(paths.local), fs.realpathSync(archive));
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) throw Error();
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== state.backupSha256) throw Error();
    checkpoint = 'database connection';
    pool = (options.poolFactory ?? (config => new Pool(config)))({ host: '127.0.0.1', port: state.port, user: 'tiktok_staging', password: state.password, database: state.database, connectionTimeoutMillis: 10000, statement_timeout: 120000 });
    client = await pool.connect();
    checkpoint = 'live identity';
    const actual = await client.query('SELECT current_database() AS database, host(inet_server_addr()) AS host, inet_server_port() AS port');
    if (actual.rows.length !== 1 || actual.rows[0].database !== state.database || actual.rows[0].port !== state.port || actual.rows[0].host !== '127.0.0.1') throw Error();
    const pinned = client, pinnedPool = pool;
    let closed = false;
    return {
      identity: { database: state.database, port: state.port, backupSha256: state.backupSha256 },
      query: async (text, params) => { if (closed) throw new Error('Staging connection is closed'); return pinned.query(text, params); },
      close: async () => { if (!closed) { closed = true; pinned.release(); await pinnedPool.end(); } },
    };
  } catch {
    client?.release();
    if (pool) await pool.end().catch(() => {});
    throw new Error(`Staging verification failed at ${checkpoint}; check local state, backup and restore identity`);
  }
}
