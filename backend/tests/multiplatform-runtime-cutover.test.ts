import test from 'node:test';
import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {runRuntimeCutoverRehearsal} from '../src/multiplatform/runtimeRehearsal';
import type {VerifiedStage} from '../src/multiplatform/stagingContext';
import type {DatabaseQuery} from '../src/config/db';
import {completeStagedCutover,rollbackStagedRuntime} from '../src/multiplatform/runtimeCutover';
import {legacyFingerprints,verifyLegacyTikTok} from '../src/multiplatform/verifyTikTok';
import {assertRuntimeOverviewParity} from '../src/multiplatform/cutover';

test('existing runtime drains, reconciles tail, switches to v2 and replays rollback without duplicate data',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const stage={query:f.query,identity:{database:'tiktok_stage_fixture',port:55432,backupSha256:f.backupSha256},close:async()=>{}} as VerifiedStage;
  const result=await runRuntimeCutoverRehearsal(f.query,stage);
  assert.equal(result.status,'passed');
  assert.equal(result.legacyDrainVerified,true);
  assert.equal(result.v2DrainVerified,true);
  assert.equal(result.replayIdempotent,true);
  assert.equal(result.legacyAdmissionRestored,true);
  assert.deepEqual(result.overviewPeriods,[7,30,90]);
  assert.ok(result.tail.inserted>0);
  assert.ok(result.tail.updated>0);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership WHERE account_id=$1',[result.accountId])).rows[0].writer,'legacy');
  assert.ok((await f.query('SELECT count(*)::int n FROM analytics_v2.legacy_observation_revisions')).rows[0].n>0);
 } finally {await f.pg.close();}
});

test('a crash after tail import leaves legacy paused and retry reuses the imported revisions',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  await f.query(`UPDATE channel_daily_stats SET followers=followers+1,fetched_at=fetched_at+interval '1 second' WHERE id=(SELECT max(id) FROM channel_daily_stats)`);
  const options={workspaceId:a.workspace_id,accountId:a.id,sourceInstance:f.sourceInstance,importPolicyVersion:f.policyVersionId,providerId:'fixture'};
  let crash=true;
  const injected=(async(sql:string,params?:unknown[])=>{if(crash&&sql.startsWith("UPDATE analytics_v2.writer_ownership SET writer='v2'")){crash=false;throw new Error('Injected handoff failure');}return f.query(sql,params);}) as DatabaseQuery;
  await assert.rejects(completeStagedCutover(injected,options),/Injected handoff/);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership WHERE account_id=$1',[a.id])).rows[0].writer,'paused');
  const counts=(await f.query('SELECT count(*)::int n FROM analytics_v2.account_observations')).rows;
  assert.equal((await completeStagedCutover(f.query,options)).status,'v2');
  assert.deepEqual((await f.query('SELECT count(*)::int n FROM analytics_v2.account_observations')).rows,counts);
  assert.equal((await verifyLegacyTikTok(f.query,f.sourceInstance)).passed,true);
 } finally {await f.pg.close();}
});

test('a rollback storage failure preserves the public dataset and keeps admission paused until replay succeeds',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const stage={query:f.query,identity:{database:'tiktok_stage_fixture',port:55432,backupSha256:f.backupSha256},close:async()=>{}} as VerifiedStage;
  let baseline:Awaited<ReturnType<typeof legacyFingerprints>>|undefined;let crash=true;
  const injected=(async(sql:string,params?:unknown[])=>{
   if(!baseline&&sql.startsWith('UPDATE public.channels SET')) baseline=await legacyFingerprints(f.query);
   if(crash&&sql.startsWith('INSERT INTO public.video_stats')){crash=false;throw new Error('Injected replay failure');}
   return f.query(sql,params);
  }) as DatabaseQuery;
  await assert.rejects(runRuntimeCutoverRehearsal(injected,stage),/Injected replay/);
  assert.ok(baseline);assert.deepEqual(await legacyFingerprints(f.query),baseline);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership WHERE account_id=$1',[a.id])).rows[0].writer,'paused');
  const options={workspaceId:a.workspace_id,accountId:a.id,sourceInstance:f.sourceInstance,importPolicyVersion:f.policyVersionId,providerId:'runtime_fixture'};
  assert.equal((await rollbackStagedRuntime(f.query,options)).status,'legacy');
  await assertRuntimeOverviewParity(f.query,a.id,a.current_handle);
 } finally {await f.pg.close();}
});
