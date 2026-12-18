import {test} from 'node:test';import assert from 'node:assert/strict';
import {productionRuntimeFixture} from './helpers/productionRuntimeFixture';
import {ProductionBudget,retryAfter} from '../src/ops/productionBudget';import {createBudgetedProvider,withProviderBudget} from '../src/ops/budgetedProvider';
import {createProductionRuntime} from '../src/ops/productionRuntime';import {readSyncConfig} from '../src/services/syncConfig';
import {onStage} from '../src/multiplatform/v2SyncStore';import {transaction} from '../src/multiplatform/tiktokWriter';import type {Database} from '../src/config/db';
async function fixture(limit=3){
 const f=await productionRuntimeFixture();const q=f.query;
 const db:Database={query:q,transaction:work=>onStage(q,()=>transaction(q,()=>work(q)))};
 const run=(await q(`INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis) VALUES($1,$2,'tiktok_rapidapi','unit','sync',$3,'provider_subscription') RETURNING id`,[f.binding.workspaceId,f.binding.accountId,f.binding.policyVersion])).rows[0].id;
 const bucket=(await q(`INSERT INTO analytics_v2.provider_budgets(subscription_key,provider,window_start,window_end,approved_until,audit_expires_at,request_limit,remaining,status) VALUES(gen_random_uuid(),'tiktok_rapidapi',now()-interval '1 minute',now()+interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',$1,$1,'approved') RETURNING id`,[limit])).rows[0].id;
 return {...f,db,bucket,budget:new ProductionBudget(db,bucket),request:{...f.binding,runId:run,releaseSha:f.config.release.sha}};
}
test('shared reservation caps concurrent callers; pending/unknown dispatch never refunds',async()=>{
 const f=await fixture();try{
  const second=new ProductionBudget(f.db,f.bucket);
  const results=await Promise.allSettled(Array.from({length:12},(_,i)=>(i%2?second:f.budget).reserve(f.request,'/user/info')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,3);
  const ids=results.filter(r=>r.status==='fulfilled').map(r=>(r as PromiseFulfilledResult<string>).value);
  await f.budget.complete(ids[0],null);await f.budget.complete(ids[1],500);
  await assert.rejects(second.reserve(f.request,'/user/posts'));
  assert.equal((await f.query('SELECT used FROM analytics_v2.provider_budgets WHERE id=$1',[f.bucket])).rows[0].used,3);
  assert.equal((await f.query(`SELECT count(*)::int n FROM analytics_v2.request_reservations WHERE status='reserved'`)).rows[0].n,1);
  assert.ok(await f.budget.authorize(ids[2]));
  await f.query(`UPDATE analytics_v2.provider_budgets SET approved_until=now()-interval '1 second' WHERE id=$1`,[f.bucket]);
  await assert.rejects(f.budget.authorize(ids[2]));
 }finally{await f.pg.close();}
});
test('unknown/zero quota and wrong run refuse without transport; 429 blocks shared bucket',async()=>{
 const f=await fixture(10);try{
  await f.query('UPDATE analytics_v2.provider_budgets SET remaining=NULL WHERE id=$1',[f.bucket]);await assert.rejects(f.budget.reserve(f.request,'/user/info'));
  await f.query('UPDATE analytics_v2.provider_budgets SET remaining=10 WHERE id=$1',[f.bucket]);
  await assert.rejects(f.budget.reserve({...f.request,accountId:f.binding.workspaceId},'/user/info'));
  const id=await f.budget.reserve(f.request,'/user/info'),pending=await f.budget.reserve(f.request,'/user/posts');await f.budget.complete(id,429,{'Retry-After':'60','X-Ratelimit-Requests-Remaining':'0',Authorization:'secret'});
  await assert.rejects(f.budget.authorize(pending));
  await assert.rejects(new ProductionBudget(f.db,f.bucket).reserve(f.request,'/user/info'));
  const rows=await f.query('SELECT * FROM analytics_v2.request_reservations');assert.doesNotMatch(JSON.stringify(rows),/secret|Authorization/);
  const now=new Date('2026-12-18T00:00:00Z');assert.equal(retryAfter('60',now)!.toISOString(),'2026-12-18T00:01:00.000Z');assert.equal(retryAfter('Fri, 18 Dec 2026 00:02:00 GMT',now)!.toISOString(),'2026-12-18T00:02:00.000Z');assert.equal(retryAfter('garbage',now),null);
 }finally{await f.pg.close();}
});
test('budgeted transport charges every attempt, disables redirects and sanitizes network failures',async()=>{
 const f=await fixture(3);try{
  let calls=0;
  const provider=createBudgetedProvider({budget:f.budget,host:'unit.p.rapidapi.com',apiKey:'never-store-this-secret',username:f.username,transport:{get:async(_url:string,options:any)=>{calls++;assert.equal(options.maxRedirects,0);assert.equal(options.proxy,false);throw Error('never-store-this-secret');}} as any});
  for(let i=0;i<3;i++)await assert.rejects(withProviderBudget(provider,f.request,f.username,()=>provider.profile(f.username),async()=>{}),/Transport failed/);
  await assert.rejects(withProviderBudget(provider,f.request,f.username,()=>provider.profile(f.username),async()=>{}),/budget unavailable/);
  assert.equal(calls,3);assert.doesNotMatch(JSON.stringify((await f.query('SELECT * FROM analytics_v2.request_reservations')).rows),/never-store|secret/);
 }finally{await f.pg.close();}
});
test('production core uses the scoped budgeted transport without logical double reservation',async()=>{
 const f=await fixture(5);try{
  const context=await f.context();let calls=0;
  const provider=createBudgetedProvider({budget:f.budget,host:'unit.p.rapidapi.com',apiKey:'unit-secret',username:f.username,transport:{get:async(url:string)=>{calls++;return {status:200,headers:{},data:{data:url==='/user/info'?{user:{uniqueId:f.username,nickname:'Unit'},stats:{followerCount:1,heartCount:2,videoCount:0}}:{videos:[],hasMore:false}}};}} as any});
  const runtime=createProductionRuntime(context,f.binding,provider,{...readSyncConfig({SYNC_SCHEDULER_MODE:'off'}),delayMs:0},{});
  assert.equal((await runtime.run(f.username,'manual','latest')).run?.status,'succeeded');assert.equal(calls,2);
  assert.equal((await f.query('SELECT used FROM analytics_v2.provider_budgets WHERE id=$1',[f.bucket])).rows[0].used,2);await runtime.close();
 }finally{await f.pg.close();}
});
