import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type {Server} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {initializeStagedServing,completeStagedCutover} from '../src/multiplatform/runtimeCutover';
import {collectStagingMonitoring,type MonitorBinding} from '../src/ops/stagingMonitoring';
import {createDataRuntime,type DataRuntime} from '../src/ops/dataRuntime';
import {createStagingMonitoringRouter} from '../src/routes/stagingMonitoring';
import {readSecurityConfig} from '../src/services/security';
import {probeStagingMonitor} from '../src/ops/stagingMonitorCli';

async function setup(){
  const f=await createFixture();
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const scope={workspaceId:a.workspace_id,accountId:a.id,sourceInstance:f.sourceInstance,importPolicyVersion:f.policyVersionId,providerId:'tiktok_rapidapi'};
  await initializeStagedServing(f.query,scope);await completeStagedCutover(f.query,scope);
  const budgetId=(await f.query(`INSERT INTO analytics_v2.provider_budgets(provider,subscription_key,window_start,window_end,approved_until,audit_expires_at,request_limit,used,remaining,status)
    VALUES('tiktok_rapidapi',gen_random_uuid(),now()-interval '1 minute',now()+interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',10,1,9,'approved') RETURNING id`)).rows[0].id;
  const binding:MonitorBinding={...scope,username:'fixture',budgetId};
  const read=async<T>(work:(q:typeof f.query)=>Promise<T>)=>{
    await f.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');try{const value=await work(f.query);await f.query('COMMIT');return value;}catch(error){await f.query('ROLLBACK');throw error;}
  };
  return {...f,binding,scope,read,report:()=>read(q=>collectStagingMonitoring(q,binding))};
}
const has=(r:Awaited<ReturnType<typeof collectStagingMonitoring>>,code:string)=>r.signals.some(s=>s.code===code);

test('staging monitor reads scoped eligible freshness, explicit quota and unknown last success without any writes',async()=>{
  const f=await setup();try{
    const statements:string[]=[];
    const report=await f.read(q=>collectStagingMonitoring(async(sql,params)=>{statements.push(sql);return q(sql,params);},f.binding));
    assert.equal(report.severity,'maintenance');assert.equal(report.serving.available,true);assert.equal(report.serving.mode,'v2');
    assert.equal(report.sync.lastSuccessfulAt,null);assert.equal(report.sync.successAgeSeconds,null);assert.ok(has(report,'NO_SYNC_SUCCESS_RECORDED'));
    assert.ok(report.freshness.profileAgeSeconds!>0);assert.ok(has(report,'DATA_AGE_ABOVE_REFERENCE'));assert.equal(report.freshness.automaticSyncExpected,false);
    assert.equal(report.quota.remaining,9);assert.equal(report.quota.usedPercent,10);assert.equal(report.workers.running,0);
    assert.ok(statements.every(sql=>/^\s*(SELECT|SET LOCAL)\b/i.test(sql)));assert.equal(report.automaticActions,false);
    assert.ok(!JSON.stringify(report).includes('Fixture'));assert.ok(!JSON.stringify(report).includes(f.policyVersionId));
    await assert.rejects(f.read(q=>collectStagingMonitoring(q,{...f.binding,accountId:randomUUID()})),/BINDING_UNAVAILABLE/);
  }finally{await f.pg.close();}
});

test('quota monitor never guesses a bucket and detects high usage, holds, cooldown and expiry',async()=>{
  const f=await setup();try{
    for(const budgetId of [undefined,randomUUID()]){const r=await f.read(q=>collectStagingMonitoring(q,{...f.binding,budgetId}));assert.equal(r.quota.status,'unknown');assert.equal(r.quota.remaining,null);assert.ok(has(r,'QUOTA_UNKNOWN'));}
    for(const [used,remaining,level] of [[8,2,'warning'],[9,1,'critical']] as const){await f.query('UPDATE analytics_v2.provider_budgets SET used=$2,remaining=$3 WHERE id=$1',[f.binding.budgetId,used,remaining]);assert.equal((await f.report()).signals.find(s=>s.code==='QUOTA_USAGE_HIGH')?.level,level);}
    for(const change of ["status='held'","remaining=0","blocked_until=now()+interval '10 minutes'","approved_until=now()-interval '1 second'"]){
      await f.query(`UPDATE analytics_v2.provider_budgets SET used=1,remaining=9,status='approved',blocked_until=NULL,approved_until=now()+interval '1 hour' WHERE id=$1`,[f.binding.budgetId]);
      await f.query(`UPDATE analytics_v2.provider_budgets SET ${change} WHERE id=$1`,[f.binding.budgetId]);
      const r=await f.report();assert.equal(r.quota.status,'blocked');assert.ok(has(r,'QUOTA_BLOCKED'));
    }
    await f.query('UPDATE analytics_v2.provider_budgets SET remaining=NULL WHERE id=$1',[f.binding.budgetId]);
    assert.ok(has(await f.report(),'QUOTA_BLOCKED'),'unknown capacity must not mask expired approval');
    await f.query("UPDATE analytics_v2.provider_budgets SET approved_until=now()+interval '1 hour' WHERE id=$1",[f.binding.budgetId]);
    assert.equal((await f.report()).quota.status,'unknown');
  }finally{await f.pg.close();}
});

test('monitor exposes paused serving, expired eligible data and orphaned or overdue work without repair',async()=>{
  const f=await setup();try{
    await f.query("UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE workspace_id=$1 AND account_id=$2",[f.binding.workspaceId,f.binding.accountId]);
    let r=await f.report();assert.equal(r.serving.available,false);assert.ok(has(r,'SERVING_UNAVAILABLE'));
    await f.query("UPDATE analytics_v2.writer_ownership SET writer='v2' WHERE workspace_id=$1 AND account_id=$2",[f.binding.workspaceId,f.binding.accountId]);
    await f.query("UPDATE analytics_v2.platform_accounts SET metadata_expires_at=now()-interval '1 second' WHERE id=$1",[f.binding.accountId]);
    r=await f.report();assert.equal(r.serving.available,false);assert.equal(r.freshness.profileFetchedAt,null);assert.ok(has(r,'SERVING_DATA_UNAVAILABLE'));
    await f.query('UPDATE analytics_v2.platform_accounts SET metadata_expires_at=NULL WHERE id=$1',[f.binding.accountId]);
    const run=(await f.query(`INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis,started_at)
      VALUES($1,$2,'tiktok_rapidapi','monitor-fixture','sync',$3,'legacy_backup',now()-interval '11 minutes') RETURNING id`,[f.binding.workspaceId,f.binding.accountId,f.policyVersionId])).rows[0].id;
    r=await f.report();assert.ok(has(r,'RUN_WITHOUT_LEASE'));assert.ok(has(r,'RUN_LONG_RUNNING'));
    await f.query(`UPDATE analytics_v2.account_sync_state SET active_run_id=$3,lease_token=gen_random_uuid(),lease_expires_at=now()-interval '61 seconds' WHERE workspace_id=$1 AND account_id=$2`,[f.binding.workspaceId,f.binding.accountId,run]);
    r=await f.report();assert.ok(has(r,'RUN_LEASE_EXPIRED'));assert.equal(r.workers.running,1);
    await f.query(`UPDATE analytics_v2.account_sync_state SET lease_expires_at=now()+interval '5 minutes' WHERE workspace_id=$1 AND account_id=$2`,[f.binding.workspaceId,f.binding.accountId]);
    await f.query(`INSERT INTO public.channel_sync_state(username,active_run_id,lease_expires_at) VALUES('fixture',gen_random_uuid(),now()+interval '5 minutes') ON CONFLICT(username) DO UPDATE SET active_run_id=EXCLUDED.active_run_id,lease_expires_at=EXCLUDED.lease_expires_at`);
    r=await f.report();assert.ok(has(r,'DUAL_ACTIVE_LEASE'));assert.ok(has(r,'LEASE_OWNERSHIP_CONFLICT'));
    assert.equal((await f.query('SELECT status FROM analytics_v2.ingestion_runs WHERE id=$1',[run])).rows[0].status,'running');
  }finally{await f.pg.close();}
});

test('monitor route is authenticated, target-bound, queryless, read-only and returns unavailable on collection failure',async()=>{
  const f=await setup();let server:Server|undefined;try{
    const runtime={mode:'staging-v2',monitoring:{budgetId:f.binding.budgetId},serving:{sourceInstance:f.sourceInstance},binding:{...f.binding,requiredOperation:'verify'},identity:{database:'tiktok_stage_monitor',port:55438,backupSha256:f.backupSha256},config:{schedulerMode:'off'},read:f.read} as unknown as DataRuntime;
    const app=express();app.use('/monitor',createStagingMonitoringRouter(runtime,readSecurityConfig({SYNC_API_TOKEN:'x'.repeat(40)})));
    app.use('/unavailable',createStagingMonitoringRouter({...runtime,read:async()=>{throw Error('private_connection_secret');}},readSecurityConfig({SYNC_API_TOKEN:'x'.repeat(40)})));
    server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const url=`http://127.0.0.1:${(server.address() as any).port}/monitor`,headers={Authorization:`Bearer ${'x'.repeat(40)}`};
    assert.equal((await fetch(url)).status,401);assert.equal((await fetch(url,{headers:{...headers,'X-Workspace-Id':randomUUID()}})).status,403);
    assert.equal((await fetch(url+'?budgetId='+randomUUID(),{headers})).status,400);assert.equal((await fetch(url,{method:'POST',headers})).status,405);
    const response=await fetch(url,{headers});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).scope,'verified-local-staging');
    assert.equal((await fetch(url,{headers})).status,429);
    const failed=await fetch(url.replace('/monitor','/unavailable'),{headers});assert.equal(failed.status,503);const error=await failed.text();assert.ok(error.includes('MONITOR_UNAVAILABLE'));assert.ok(!error.includes('private_connection_secret'));
    assert.throws(()=>createStagingMonitoringRouter({...runtime,mode:'legacy'},readSecurityConfig()),/VERIFIED/);
  }finally{if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}await f.pg.close();}
});

test('monitor opt-in is rejected before a connector opens when not attached to explicit staging serving',async()=>{
  let opened=0;const openStage=async()=>{opened++;throw Error('must not open');};
  for(const env of [{STAGING_MONITORING_ENABLED:'true'},{STAGING_MONITORING_ENABLED:'yes'},{STAGING_MONITORING_BUDGET_ID:randomUUID()}])await assert.rejects(createDataRuntime({env,openStage}));
  assert.equal(opened,0);
});

test('one-shot collector rejects nonlocal targets, expired responses and redirects without exposing the token',async()=>{
  const token='s'.repeat(40),env={STAGING_API_TOKEN:token};let calls=0;
  await assert.rejects(probeStagingMonitor({...env,STAGING_MONITOR_URL:'https://example.com/api/staging/monitoring'},async()=>{calls++;throw Error();}));assert.equal(calls,0);
  const body={schemaVersion:1,scope:'verified-local-staging',severity:'warning',checkedAt:new Date().toISOString(),validUntil:new Date(Date.now()+60000).toISOString(),signals:[]};
  // Use exactly one checked timestamp, as the server does.
  body.validUntil=new Date(Date.parse(body.checkedAt)+60000).toISOString();
  const result=await probeStagingMonitor(env,(async(_url,init)=>{assert.equal((init?.headers as any).Authorization,`Bearer ${token}`);assert.equal(init?.redirect,'error');return Response.json(body);}) as typeof fetch);
  assert.equal(result.severity,'warning');assert.ok(!JSON.stringify(result).includes(token));
  await assert.rejects(probeStagingMonitor(env,(async()=>Response.json({...body,validUntil:'2000-01-01'})) as typeof fetch));
  await assert.rejects(probeStagingMonitor(env,(async()=>new Response('unavailable',{status:503})) as typeof fetch));
});
