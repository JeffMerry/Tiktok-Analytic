import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type {Server} from 'http';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {createDataRuntime} from '../src/ops/dataRuntime';
import {createAnalyticsV2Router} from '../src/routes/analyticsV2';
import {readSecurityConfig} from '../src/services/security';
import type {TikTokProvider} from '../src/services/syncTypes';
test('v2 HTTP surface authenticates, binds account, gates ownership and never falls back to legacy',async()=>{
 const f=await createFixture();let server:Server|undefined;
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const account=(await f.query('SELECT id,workspace_id FROM analytics_v2.platform_accounts LIMIT 1')).rows[0];
  const syncPolicy=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('tiktok_rapidapi','legacy_backup','http-sync','["sync"]','2026-01-01','2026-01-01','test') RETURNING id`)).rows[0].id;
  await f.query(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer,provider) VALUES($1,$2,'v2','tiktok_rapidapi') ON CONFLICT(workspace_id,account_id) DO UPDATE SET writer='v2',provider='tiktok_rapidapi'`,[account.workspace_id,account.id]);
  const runtime=await createDataRuntime({env:{SYNC_WRITER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_WORKSPACE_ID:account.workspace_id,SYNC_ACCOUNT_ID:account.id,SYNC_PROVIDER_ID:'tiktok_rapidapi',SYNC_POLICY_VERSION:syncPolicy,SYNC_ACCESS_BASIS:'legacy_backup'},provider:{} as TikTokProvider,openStage:async()=>({identity:{database:'tiktok_stage_http',port:55432,backupSha256:'a'.repeat(64)},query:f.query,close:async()=>{}})});
  const token='t'.repeat(40),app=express();let outbound=0;
  app.use('/api/v2/analytics',createAnalyticsV2Router(runtime,readSecurityConfig({SYNC_API_TOKEN:token}),{now:()=>new Date('2026-12-15T00:00:00Z'),fetch:async()=>{outbound++;throw Error('unexpected');},limiter:{consume:async()=>({allowed:true,retryAfter:1,remaining:1})}}));
  server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}/api/v2/analytics`;
  const get=(url:string)=>fetch(base+url,{headers:{Authorization:`Bearer ${token}`}});
  assert.equal((await fetch(base+'/overview/fixture')).status,401);
  assert.equal((await get('/overview/fixture?workspace_id=other')).status,403);
  assert.equal((await get('/overview/other')).status,404);
  for(const path of ['/overview/fixture?days=no','/videos/fixture?sortBy=DROP','/videos/fixture?limit=101','/calendar/fixture?month=13'])assert.equal((await get(path)).status,400,path);
  for(const endpoint of ['overview','videos','channel','growth','calendar','best-time','trends']){
   const response=await get(`/${endpoint}/fixture`);assert.equal(response.status,200,endpoint);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).apiVersion,2);
  }
  await f.query(`UPDATE analytics_v2.publication_observations SET views_count=9007199254740993 WHERE views_count IS NOT NULL`);
  const exactResponse=await get('/videos/fixture?sortBy=views_count');assert.equal(exactResponse.status,200);
  const exactPayload=await exactResponse.json();assert.equal(exactPayload.apiVersion,2);
  assert.equal(exactPayload.data.data[0].views_count,'9007199254740993');
  await f.query(`TRUNCATE channels CASCADE`);
  assert.equal((await get('/overview/fixture')).status,200);
  assert.equal((await get('/proxy-image?url='+encodeURIComponent('https://p16.tiktokcdn.com/untracked'))).status,404);assert.equal(outbound,0);
  for(const writer of ['paused','legacy']){await f.query(`UPDATE analytics_v2.writer_ownership SET writer=$1`,[writer]);const response=await get('/videos/fixture');assert.equal(response.status,503);assert.deepEqual(await response.json(),{apiVersion:2,status:'Error',code:'READER_UNAVAILABLE'});}
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2',provider='fixture'`);assert.equal((await get('/videos/fixture')).status,503);
 }finally{if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}await f.pg.close();}
});
