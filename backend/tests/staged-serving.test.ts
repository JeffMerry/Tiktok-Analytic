import {test} from 'node:test';import assert from 'node:assert/strict';import express from 'express';import type {Server} from 'node:http';
import {createFixture} from './helpers/multiplatformFixture';import {importLegacyTikTok} from '../src/multiplatform/importTikTok';import {createDataRuntime} from '../src/ops/dataRuntime';
import {initializeStagedServing,completeStagedCutover,rollbackStagedRuntime} from '../src/multiplatform/runtimeCutover';import {createStagedServingRouter} from '../src/routes/stagedServing';
import {legacyFingerprints} from '../src/multiplatform/verifyTikTok';import {readSecurityConfig} from '../src/services/security';import {SyncStore} from '../src/services/syncStore';import {createLegacyFence} from '../src/multiplatform/legacyFence';import {transaction} from '../src/multiplatform/tiktokWriter';
test('one serving endpoint selects validated legacy/v2, holds unsafe rollback and publishes legacy only after replay',async()=>{
 const f=await createFixture();let server:Server|undefined;
 try{
  // This fixture inserts explicit IDs; prepare its serial heads before starting the serving protocol.
  for(const t of ['channels','videos','channel_daily_stats','video_stats'])await f.query(`SELECT setval(pg_get_serial_sequence('public.${t}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${t}),0),1),EXISTS(SELECT 1 FROM public.${t}))`);
  await importLegacyTikTok(f.query,{...f,dryRun:false});const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const p=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference,expires_at) VALUES('tiktok_rapidapi','synthetic','serving-fixture','["sync","verify"]',90,now()-interval '1 day',now(),'unit only',now()+interval '90 days') RETURNING id`)).rows[0].id;
  const options={workspaceId:a.workspace_id,accountId:a.id,sourceInstance:f.sourceInstance,importPolicyVersion:f.policyVersionId,providerId:'tiktok_rapidapi'};
  await initializeStagedServing(f.query,options);
  let providerCalls=0;
  const runtime=await createDataRuntime({env:{SYNC_WRITER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_WORKSPACE_ID:a.workspace_id,SYNC_ACCOUNT_ID:a.id,SYNC_PROVIDER_ID:'tiktok_rapidapi',SYNC_POLICY_VERSION:p,SYNC_ACCESS_BASIS:'synthetic',STAGING_SERVING_ENABLED:'true',STAGING_SERVING_SOURCE_INSTANCE:f.sourceInstance,SYNC_REQUEST_DELAY_MS:'0'},provider:{profile:async()=>{providerCalls++;return {username:'fixture',displayName:'Live v2 fixture',avatarUrl:'',isVerified:false,followers:1300,likes:3000,videoCount:4};},posts:async()=>{providerCalls++;return {videos:[{videoId:'serving-new',caption:'New v2 publication',coverUrl:'',duration:2,postedAt:new Date(),views:100,likes:10,comments:1,shares:0,favorites:0}],nextCursor:null};}},openStage:async()=>({query:f.query,identity:{database:'tiktok_stage_serving',port:55432,backupSha256:f.backupSha256},close:async()=>{}})});
  const token='s'.repeat(40),app=express();app.use('/api/serving/analytics',createStagedServingRouter(runtime,readSecurityConfig({SYNC_API_TOKEN:token}),{limiter:{consume:async()=>({allowed:true,retryAfter:1,remaining:1})}}));
  server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base=`http://127.0.0.1:${(server.address() as any).port}/api/serving/analytics`;
  const get=(path:string)=>fetch(base+path,{headers:{Authorization:`Bearer ${token}`}});
  assert.equal((await fetch(base+'/overview/fixture')).status,401);
  assert.equal((await get('/overview/other')).status,404);assert.equal((await get('/videos/fixture?limit=101')).status,400);
  const initial=await (await get('/overview/fixture?days=7')).json();assert.equal(initial.apiVersion,1);assert.equal(initial.serving.mode,'legacy');
  await assert.rejects(runtime.sync.run('fixture','manual','latest'));assert.equal(providerCalls,0);
  assert.equal((await completeStagedCutover(f.query,options)).status,'v2');
  assert.equal((await runtime.sync.run('fixture','manual','latest')).run?.status,'succeeded');assert.equal(providerCalls,2);
  for(const endpoint of ['overview','videos','channel','growth','calendar','best-time','trends']){const response=await get(`/${endpoint}/fixture`);assert.equal(response.status,200,endpoint);assert.equal(response.headers.get('cache-control'),'no-store');const body=await response.json();assert.equal(body.apiVersion,2);assert.equal(body.serving.mode,'v2');}
  const videos=await (await get('/videos/fixture')).json();const newVideo=videos.data.data.find((v:any)=>v.video_id==='serving-new');assert.ok(newVideo.id);
  assert.equal((await f.query(`SELECT target_id FROM analytics_v2.legacy_mappings WHERE entity='videos' AND target_id=$1`,[newVideo.id])).rows.length,0);
  const before=await legacyFingerprints(f.query);
  await f.query('UPDATE analytics_v2.publication_observations SET views_count=2147483648 WHERE publication_id=$1',[newVideo.id]);
  await assert.rejects(rollbackStagedRuntime(f.query,options),/LEGACY_REPLAY_BLOCKED/);assert.deepEqual(await legacyFingerprints(f.query),before);assert.equal((await get('/overview/fixture')).status,503);
  await f.query('UPDATE analytics_v2.publication_observations SET views_count=100 WHERE publication_id=$1',[newVideo.id]);
  assert.equal((await rollbackStagedRuntime(f.query,options)).status,'legacy');
  const after=await (await get('/videos/fixture')).json();assert.equal(after.apiVersion,1);assert.equal(after.serving.readOnly,true);assert.ok(after.data.find((v:any)=>v.tiktok_video_id==='serving-new'));
  const count=await legacyFingerprints(f.query);assert.equal((await rollbackStagedRuntime(f.query,options)).alreadyComplete,true);assert.deepEqual(await legacyFingerprints(f.query),count);
  const fenced=new SyncStore({query:f.query,transaction:work=>transaction(f.query,()=>work(f.query))},createLegacyFence(a.workspace_id));await assert.rejects(fenced.acquire('fixture','manual','latest'));
  await f.query(`UPDATE public.channels SET display_name='unexpected drift' WHERE username='fixture'`);assert.equal((await get('/overview/fixture')).status,503);
 }finally{if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}await f.pg.close();}
});
