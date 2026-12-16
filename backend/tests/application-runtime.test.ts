import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Server} from 'node:http';
import {createApplication} from '../src/app';
import {readSecurityConfig} from '../src/services/security';
import type {DataRuntime} from '../src/ops/dataRuntime';
import type {DatabaseQuery} from '../src/config/db';
const token='stage-operator-'.padEnd(40,'x');
const workspaceId='11111111-1111-4111-8111-111111111111';
function runtime(mode:DataRuntime['mode']) {
 const sql:string[]=[];
 const query=(async(text:string)=>{sql.push(text);return {rows:text.includes('NOW()')?[{now:'stage-clock'}]:[{hits:1,retry_after:60}]};}) as DatabaseQuery;
 return {sql,value:{mode,database:{query,transaction:async(work:any)=>work(query)},read:async(work:any)=>work(query),
  config:{schedulerMode:'off'},binding:mode==='legacy'?undefined:{workspaceId,accountId:'account',username:'demo',requiredOperation:'verify'},
  sync:{config:{schedulerMode:'off'},status:async()=>({source:'stage'})},close:async()=>{}} as DataRuntime};
}
async function serve(value:DataRuntime,work:(base:string)=>Promise<void>) {
 const app=createApplication(value,readSecurityConfig({SYNC_API_TOKEN:token}));
 const server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try {await work(`http://127.0.0.1:${(server.address() as any).port}`);}
 finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
test('health and staged sync status use the injected database; stage API requires operator workspace',async()=>{
 const f=runtime('staging-legacy');
 await serve(f.value,async base=>{
  const health=await fetch(base+'/health');assert.equal(health.status,200);
  assert.deepEqual(await health.json(),{status:'OK',db_time:'stage-clock',schedulerMode:'off',dataMode:'staging-legacy'});
  assert.equal((await fetch(base+'/api/sync/demo')).status,401);
  assert.equal((await fetch(base+'/api/sync/demo',{headers:{authorization:`Bearer ${token}`,'x-workspace-id':'other'}})).status,403);
  const status=await fetch(base+'/api/sync/demo',{headers:{authorization:`Bearer ${token}`}});
  assert.equal(status.status,200);assert.equal((await status.json()).data.source,'stage');
 });
 assert.ok(f.sql.some(s=>s.includes('api_rate_limits')));
 assert.ok(f.sql.includes('SELECT NOW()'));
});
test('staging-v2 blocks old analytics routes and legacy runtime does not expose v2',async()=>{
 for(const mode of ['staging-v2','legacy'] as const){
  const f=runtime(mode);
  await serve(f.value,async base=>{
   const response=await fetch(base+(mode==='legacy'?'/api/v2/analytics/overview/demo':'/api/analytics/overview/demo'),{headers:{authorization:`Bearer ${token}`}});
   assert.equal(response.status,mode==='legacy'?404:409);
  });
  assert.deepEqual(f.sql,[]);
 }
});

test('health identifies a valid deployed release without exposing environment values',async()=>{
 const before=process.env.RELEASE_SHA;
 try{
  for(const value of ['a'.repeat(40),'unit-invalid-sha']){
   process.env.RELEASE_SHA=value;
   await serve(runtime('legacy').value,async base=>{
    const body=await (await fetch(base+'/health')).json();
    assert.equal(body.releaseSha,value.length===40?value:undefined);
   });
  }
 }finally{if(before===undefined)delete process.env.RELEASE_SHA;else process.env.RELEASE_SHA=before;}
});
