import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolveStagePaths, validateStageState, stagePort } from '../src/multiplatform/stagingPaths';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { runCli } from '../src/multiplatform/cli';

test('paths preserve defaults and isolate named rehearsals', () => {
  const root = path.resolve('fixture');
  assert.equal(resolveStagePaths(root).stageRoot, path.join(root, '.local', 'staging-postgres'));
  assert.equal(resolveStagePaths(root).backupPointer, path.join(root, '.local', 'latest-backup.json'));
  assert.equal(resolveStagePaths(root, 'round-1').stageRoot, path.join(root, '.local', 'staging-runs', 'round-1', 'staging-postgres'));
  for (const name of ['', '../escape', 'a/b', 'a'.repeat(81)]) assert.throws(() => resolveStagePaths(root, name));
  assert.equal(stagePort(undefined, undefined), 55432);
  assert.equal(stagePort('round-1', '55433'), 55433);
  assert.throws(() => stagePort(undefined, '55433'));
  for (const port of ['5432', '55440', '55433x', '055433']) assert.throws(() => stagePort('round-1', port));
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-stage-'));
  const paths = resolveStagePaths(root);
  fs.mkdirSync(paths.stageRoot, { recursive: true });
  const archive = path.join(paths.local, 'fixture.dump');
  fs.writeFileSync(archive, 'synthetic backup');
  const hash = createHash('sha256').update('synthetic backup').digest('hex');
  const state = { database: 'tiktok_stage_fixture', port: 55432, password: 'SECRET', data: path.join(paths.stageRoot, 'data'), backupSha256: hash };
  const restore = { database: state.database, backupSha256: hash, exactTableVerification: true };
  const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value));
  write(paths.stateFile, state);
  write(paths.backupPointer, { archive: path.relative(root, archive), sha256: hash });
  write(paths.restoreReport, restore);
  return { root, paths, state, restore, write, archive };
}

test('guard rejects bad manifests and target state before connecting, without secrets', async () => {
  const cases = [
    (f: ReturnType<typeof fixture>) => f.write(f.paths.stateFile, { ...f.state, port: 5432 }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.stateFile, { ...f.state, host: 'remote.example' }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.stateFile, { ...f.state, database: 'production' }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.stateFile, { ...f.state, data: path.join(f.root, 'other') }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.restoreReport, { ...f.restore, database: 'tiktok_stage_other' }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.restoreReport, { ...f.restore, backupSha256: '0'.repeat(64) }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.restoreReport, { ...f.restore, exactTableVerification: false }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.restoreReport, { ...f.restore, tables:[{name:'analytics_v2.publications'}],retentionPurgedBeforeReaders:false }),
    (f: ReturnType<typeof fixture>) => f.write(f.paths.backupPointer, { archive: path.relative(f.root, f.archive), sha256: '0'.repeat(64) }),
    (f: ReturnType<typeof fixture>) => fs.writeFileSync(f.archive, 'tampered'),
    (f: ReturnType<typeof fixture>) => fs.unlinkSync(f.archive),
    (f: ReturnType<typeof fixture>) => fs.writeFileSync(f.paths.stateFile, '{SECRET'),
  ];
  for (const corrupt of cases) {
    const f = fixture(); let connected = false;
    try {
      corrupt(f);
      await assert.rejects(openVerifiedStage(f.root, { poolFactory: () => { connected = true; throw Error('SECRET'); } }), error => !String(error).includes('SECRET'));
      assert.equal(connected, false);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('live identity checked on pinned client, retained for writes and released on close', async () => {
  const f = fixture(); const queries: string[] = []; let released = false; let ended = false;
  try {
    const stage = await openVerifiedStage(f.root, { poolFactory: () => ({
      connect: async () => ({ query: async (sql: string) => { queries.push(sql); return { rows: [{ database: f.state.database, host: '127.0.0.1', port: 55432 }] }; }, release: () => { released = true; } }),
      end: async () => { ended = true; },
    }) as any });
    assert.match(queries[0], /current_database/);
    await stage.query('BEGIN');
    assert.equal(queries[1], 'BEGIN');
    await stage.close();
    assert.equal(released && ended, true);
    await assert.rejects(stage.query('SELECT 1'));
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('live mismatched identity rejects before writes and closes resources', async () => {
  for (const identity of [{ database: 'production', host: '127.0.0.1', port: 55432 }, { database: 'tiktok_stage_fixture', host: '192.0.2.1', port: 55432 }, { database: 'tiktok_stage_fixture', host: '127.0.0.1', port: 5432 }]) {
    const f = fixture(); const queries: string[] = []; let released = false; let ended = false;
    try {
      await assert.rejects(openVerifiedStage(f.root, { poolFactory: () => ({ connect: async () => ({ query: async (sql: string) => { queries.push(sql); return { rows: [identity] }; }, release: () => { released = true; } }), end: async () => { ended = true; } }) as any }));
      assert.equal(queries.length, 1);
      assert.equal(released && ended, true);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('unknown CLI commands reject before opening stage', async () => {
  let opened = false;
  await assert.rejects(runCli(['production-migrate'], '.', async () => { opened = true; throw Error('opened'); }));
  assert.equal(opened, false);
});

test('status reports only verified nonsecret identity and always closes', async () => {
  let closed = false; let queried = false;
  const identity = { database: 'tiktok_stage_fixture', port: 55432, backupSha256: 'a'.repeat(64) };
  const report = await runCli(['status'], '.', async () => ({ identity,
    query: async () => { queried = true; throw Error('status must not query again'); },
    close: async () => { closed = true; },
  }));
  assert.deepEqual(report, identity);
  assert.equal(closed, true);
  assert.equal(queried, false);
});
