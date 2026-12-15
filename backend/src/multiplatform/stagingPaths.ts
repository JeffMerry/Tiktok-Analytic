import path from 'path';

export function resolveStagePaths(root: string, runId?: string) {
  if (runId !== undefined && !/^[a-zA-Z0-9_-]{1,80}$/.test(runId)) throw new Error('Invalid staging run ID');
  const local = path.resolve(root, '.local');
  const runRoot = runId === undefined ? local : path.join(local, 'staging-runs', runId);
  const stageRoot = path.join(runRoot, 'staging-postgres');
  return { local, runRoot, stageRoot, stateFile: path.join(stageRoot, 'state.json'), backupPointer: path.join(runRoot, 'latest-backup.json'), restoreReport: path.join(stageRoot, 'restore-report.json') };
}

/** Default runs retain 55432; named rehearsals can explicitly select 55432–55439. */
export function stagePort(runId?: string, requested?: string): number {
  if (runId !== undefined) resolveStagePaths('.', runId);
  const port = requested === undefined ? 55432 : /^5543[2-9]$/.test(requested) ? Number(requested) : NaN;
  if (!Number.isInteger(port) || (runId === undefined && port !== 55432)) throw new Error('Invalid isolated staging port');
  return port;
}

export interface StageState { database: string; password: string; port: number; data: string; backupSha256: string }

export function validateStageState(value: unknown, paths: ReturnType<typeof resolveStagePaths>, runId?: string): StageState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid isolated staging state');
  const s = value as Record<string, unknown>;
  if (typeof s.database !== 'string' || !/^tiktok_stage_[a-z0-9_]+$/.test(s.database) || s.database.length > 63 ||
    typeof s.password !== 'string' || !s.password || typeof s.data !== 'string' || path.resolve(s.data) !== path.join(paths.stageRoot, 'data') ||
    typeof s.backupSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(s.backupSha256) || typeof s.port !== 'number' ||
    (s.host !== undefined && s.host !== '127.0.0.1')) throw new Error('Invalid isolated staging state');
  stagePort(runId, String(s.port));
  return s as unknown as StageState;
}
