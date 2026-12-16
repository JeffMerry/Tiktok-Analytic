import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {createFixture} from './helpers/multiplatformFixture';
import {runCutoverRehearsal} from '../src/multiplatform/cutover';
import {createSyncRuntime} from '../src/multiplatform/runtimeFactory';
import {readSyncConfig} from '../src/services/syncConfig';
import {SyncError} from '../src/services/syncTypes';

const config={...readSyncConfig({}),schedulerMode:'off' as const,delayMs:0,olderPages:1};
const video={videoId:'runtime',caption:'runtime',coverUrl:'',duration:1,postedAt:new Date(),views:1,likes:1,comments:0,shares:0,favorites:0};
const profile={username:'fixture',displayName:'Runtime',avatarUrl:'',isVerified:false,followers:40,likes:50,videoCount:2};
test('runtime stores complete page and continuation atomically, reports quota partial and retains older cursor on latest',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query);
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2' WHERE account_id=$1`,[r.accountId]);
  const policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  const username=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0].current_handle;
  let quota=false;
  const provider={profile:async()=>profile,posts:async(_u:string,c:string)=>{
   if(c==='0') return {videos:[video],nextCursor:'new-latest'};
   if(quota) throw new SyncError('HTTP_429','quota');
   return {videos:[{...video,videoId:'older-runtime'}],nextCursor:'continued'};
  }};
  const stage={query:f.query,identity:{database:'tiktok_stage_runtime',port:55432,backupSha256:'a'.repeat(64)},close:async()=>{}};
  const runtime=createSyncRuntime({mode:'staging-v2',stage,workspaceId:r.workspaceId,providerId:'fixture',policyVersion:policy,accessBasis:'synthetic',provider,config});
  const legacyBefore=(await f.query(`SELECT count(*)::int AS n FROM video_stats`)).rows[0].n;
  const first=await runtime.run(username,'manual','rotating');
  assert.equal(first.run?.status,'succeeded');assert.equal(first.run?.api_requests,3);assert.equal(first.run?.pages_processed,2);assert.equal(first.run?.videos_processed,2);assert.equal(first.run?.mode,'rotating');
  const cursor=()=>f.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1 AND provider='fixture'`,[r.accountId]).then(x=>x.rows[0].cursor);
  assert.equal((await cursor()).older_cursor,'continued');
  quota=true;
  const second=await runtime.run(username,'manual','rotating');
  assert.equal(second.run?.status,'partial'); assert.equal(second.run?.error_code,'HTTP_429');assert.equal(second.run?.api_requests,3);
  assert.equal((await cursor()).older_cursor,'continued');
  const latest=await runtime.run(username,'manual','latest');
  assert.equal(latest.run?.api_requests,2); assert.equal(latest.run?.mode,'latest');assert.equal((await cursor()).older_cursor,'continued');
  const status=await runtime.status(username);assert.equal(status.running,false);assert.equal(status.history.length>=3,true);
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM video_stats`)).rows[0].n,legacyBefore);
  await assert.rejects(runtime.run('missing','manual','latest'),/workspace/);
  const otherPolicy=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('other-runtime','synthetic','runtime','["sync"]',now(),now(),'test') RETURNING id`)).rows[0].id;
  let providerRequests=0;
  const mismatched=createSyncRuntime({mode:'staging-v2',stage,workspaceId:r.workspaceId,providerId:'other-runtime',policyVersion:otherPolicy,accessBasis:'synthetic',config,provider:{profile:async()=>{providerRequests++;return profile;},posts:async()=>{providerRequests++;return {videos:[],nextCursor:null};}}});
  await assert.rejects(mismatched.run(username,'manual','latest'),/provider/i);assert.equal(providerRequests,0);
  const daily=await runtime.run(username,'cron','latest'); assert.equal(daily.run?.source,'cron');
  assert.equal((await runtime.run(username,'scheduler','latest')).skipped,true);
  assert.equal((await runtime.status(username)).latestRun?.error_message,null);

 }finally{await f.pg.close();}
});
test('factory rejects unverified v2 and unknown modes without database access',()=>{
 const provider={profile:async()=>profile,posts:async()=>({videos:[],nextCursor:null})};
 assert.throws(()=>createSyncRuntime({mode:'unknown',provider,config}),/SYNC_WRITER_MODE/);
 assert.throws(()=>createSyncRuntime({mode:'staging-v2',provider,config}),/verified local stage/);
});
test('runtime rolls back invalid pages and fences a replaced lease, while draining allows only existing workers',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query);
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2' WHERE account_id=$1`,[r.accountId]);
  const username=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0].current_handle;
  const policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  const options={mode:'staging-v2',stage:{query:f.query,identity:{database:'tiktok_stage_runtime',port:55432,backupSha256:'a'.repeat(64)},close:async()=>{}},workspaceId:r.workspaceId,providerId:'fixture',policyVersion:policy,accessBasis:'synthetic',config};
  const broken=createSyncRuntime({...options,provider:{profile:async()=>profile,posts:async()=>({videos:[{...video,videoId:'atomic-first'},{...video,videoId:'atomic-bad',views:-1}],nextCursor:'bad'})}});
  const before=(await f.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1 AND provider='fixture'`,[r.accountId])).rows[0].cursor;
  const result=await broken.run(username,'manual','latest');assert.equal(result.run?.status,'partial');assert.equal(result.run?.pages_processed,0);
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM analytics_v2.publications WHERE external_publication_id='atomic-first'`)).rows[0].n,0);
  assert.equal((await f.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1 AND provider='fixture'`,[r.accountId])).rows[0].cursor.older_cursor,before.older_cursor);
  const lost=createSyncRuntime({...options,provider:{profile:async()=>profile,posts:async()=>{
   await f.query(`UPDATE analytics_v2.writer_ownership SET lease_token=gen_random_uuid() WHERE account_id=$1`,[r.accountId]);
   return {videos:[video],nextCursor:null};
  }}});
  await assert.rejects(lost.run(username,'manual','latest'),/หมดอายุ/);
  await f.query(`UPDATE analytics_v2.writer_ownership SET lease_expires_at=now()-interval '1 second' WHERE account_id=$1`,[r.accountId]);
  const draining=createSyncRuntime({...options,provider:{profile:async()=>profile,posts:async()=>{
   await f.query(`UPDATE analytics_v2.writer_ownership SET writer='paused',checkpoint='{"phase":"draining_v2"}' WHERE account_id=$1`,[r.accountId]);
   return {videos:[video],nextCursor:null};
  }}});
  const drained=await draining.run(username,'manual','latest');assert.equal(drained.run?.status,'succeeded');assert.equal(drained.run?.sweep_completed,true);
  await assert.rejects(draining.run(username,'manual','latest'),/กำลัง/);
 } finally {await f.pg.close();}
});
test('staging legacy uses only verified stage and honors workspace ownership fencing',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query);
  const username=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0].current_handle;
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='legacy' WHERE account_id=$1`,[r.accountId]);
  const runtime=createSyncRuntime({mode:'staging-legacy',stage:{query:f.query,identity:{database:'tiktok_stage_runtime',port:55432,backupSha256:'a'.repeat(64)},close:async()=>{}},workspaceId:r.workspaceId,config,provider:{profile:async()=>profile,posts:async()=>({videos:[{...video,videoId:'staged-legacy'}],nextCursor:null})},database:{query:async()=>{throw new Error('Must not query production');},transaction:async()=>{throw new Error('Must not write production');}}});
  const result=await runtime.run(username,'manual','latest'); assert.equal(result.run?.status,'succeeded');
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE account_id=$1`,[r.accountId]);
  await assert.rejects(runtime.run(username,'manual','latest'),/legacy/);
  assert.equal((await runtime.status(username)).latestRun?.id,result.run?.id);
 }finally{await f.pg.close();}
});

test('deployed staging v2 rejects a provider identity different from the TikWM adapter before any request',()=>{
 const result=spawnSync(process.execPath,['--import','tsx','-e',"require('./src/services/syncRuntime.ts').syncService.status('fixture').catch(error=>{console.error(error.message);process.exitCode=1})"],{cwd:resolve(__dirname,'..'),env:{...process.env,SYNC_WRITER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_PROVIDER_ID:'fixture',SYNC_WORKSPACE_ID:'11111111-1111-4111-8111-111111111111',SYNC_POLICY_VERSION:'test-policy',SYNC_ACCESS_BASIS:'synthetic'},encoding:'utf8',timeout:15000});
 assert.notEqual(result.status,0);assert.match(result.stderr,/TikWM adapter requires SYNC_PROVIDER_ID=tiktok_rapidapi/);
});
