import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Server} from 'node:http';
import {createApplication} from '../src/app';
import {readSecurityConfig} from '../src/services/security';
import type {Database, DatabaseQuery} from '../src/config/db';

function fixture() {
 const sql:string[]=[];
 const query=(async(text:string)=>{sql.push(text);return {rows:text.includes('NOW()')?[{now:'db-clock'}]:[{hits:1,retry_after:60}]};}) as DatabaseQuery;
 const database:Database={query,transaction:async work=>work(query)};
 const sync={config:{schedulerMode:'off'},status:async()=>({source:'db'}),start:async()=>({accepted:false,skipped:true,runId:null})} as any;
 return {sql,database,sync};
}
async function serve(work:(base:string)=>Promise<void>) {
 const f=fixture();
 const app=createApplication(f.database,f.sync,readSecurityConfig({SYNC_API_TOKEN:'admin-'.padEnd(40,'x')}));
 const server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try {await work(`http://127.0.0.1:${(server.address() as any).port}`);}
 finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 return f;
}
test('health uses the injected database and sync status is public',async()=>{
 const f=await serve(async base=>{
  const health=await fetch(base+'/health');assert.equal(health.status,200);
  assert.deepEqual(await health.json(),{status:'OK',db_time:'db-clock',schedulerMode:'off',dataMode:'legacy'});
  const status=await fetch(base+'/api/sync/demo');
  assert.equal(status.status,200);assert.equal((await status.json()).data.source,'db');
 });
 assert.ok(f.sql.includes('SELECT NOW()'));
});
test('health identifies a valid deployed release without exposing environment values',async()=>{
 const before=process.env.RELEASE_SHA;
 try{
  for(const value of ['a'.repeat(40),'unit-invalid-sha']){
   process.env.RELEASE_SHA=value;
   await serve(async base=>{
    const body=await (await fetch(base+'/health')).json();
    assert.equal(body.releaseSha,value.length===40?value:undefined);
   });
  }
 }finally{if(before===undefined)delete process.env.RELEASE_SHA;else process.env.RELEASE_SHA=before;}
});
