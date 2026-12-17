import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDataRuntime} from '../src/ops/dataRuntime';
import type {Database,DatabaseQuery} from '../src/config/db';
import type {TikTokProvider} from '../src/services/syncTypes';
const provider={} as TikTokProvider;
const identity={database:'tiktok_stage_unit',port:55432,backupSha256:'a'.repeat(64)};
const env={SYNC_WRITER_MODE:'staging-v2',DATA_READER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_WORKSPACE_ID:'workspace',SYNC_ACCOUNT_ID:'account',SYNC_PROVIDER_ID:'fixture',SYNC_POLICY_VERSION:'policy',SYNC_ACCESS_BASIS:'synthetic'};
function fixture() {
 const sql:string[]=[];let closed=false;
 const query=(async(text:string)=>{sql.push(text);return {rows:text.includes('platform_accounts')?[{id:'account',current_handle:'demo',platform:'tiktok'}]:text.includes('source_policy_versions')?[{id:'policy'}]:[]};}) as DatabaseQuery;
 return {sql,stage:{query,identity,close:async()=>{closed=true;}},closed:()=>closed};
}
test('legacy construction performs no queries or staging verification',async()=>{
 let queries=0;
 const database:Database={query:async()=>{queries++;throw Error('unexpected');},transaction:async work=>work(database.query)};
 const runtime=await createDataRuntime({env:{},legacyDatabase:database,provider,openStage:async()=>{throw Error('unexpected stage');}});
 assert.equal(runtime.database,database);assert.equal(runtime.mode,'legacy');assert.equal(queries,0);
});
test('mode mismatch and invalid staging config fail before connection',async()=>{
 for(const bad of [{SYNC_WRITER_MODE:'production-v2'}, {...env,DATA_READER_MODE:'legacy'}, {...env,SYNC_SCHEDULER_MODE:'internal'}, {...env,SYNC_WORKSPACE_ID:''}]) {
  await assert.rejects(createDataRuntime({env:bad,provider,openStage:async()=>{assert.fail('connection opened');}}));
 }
});
test('stage snapshot excludes concurrent queries until commit and rejects other sync accounts',async()=>{
 const f=fixture(), runtime=await createDataRuntime({env,provider,openStage:async()=>f.stage});
 await assert.rejects(runtime.sync.status('other'));await assert.rejects(runtime.sync.run('other','manual','latest'));
 let release!:()=>void;const barrier=new Promise<void>(resolve=>release=resolve);
 let entered!:()=>void;const started=new Promise<void>(resolve=>entered=resolve);
 const snapshot=runtime.read(async query=>{await query('inside');entered();await barrier;await query('end-inside');});
 await started;const concurrent=runtime.database.query('outside');
 await Promise.resolve();assert.equal(f.sql.includes('outside'),false);release();await snapshot;await concurrent;
 assert.deepEqual(f.sql.slice(-5),['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','inside','end-inside','COMMIT','outside']);
 await runtime.close();assert.equal(f.closed(),true);
});
test('ambiguous account fails closed and closes stage',async()=>{
 const f=fixture();f.stage.query=(async()=>({rows:[]})) as DatabaseQuery;
 await assert.rejects(createDataRuntime({env,provider,openStage:async()=>f.stage}),/exactly one/);assert.equal(f.closed(),true);
});

test('maintenance admission blocks all entry points before business queries and disables metadata refresh',async()=>{
 let queries=0,calls=0;
 const database:Database={query:async()=>{queries++;throw Error('unexpected business query');},transaction:async work=>work(database.query)};
 const runtime=await createDataRuntime({env:{SYNC_SCHEDULER_MODE:'off',SYNC_ADMISSION_MODE:'paused'},legacyDatabase:database,provider:{profile:async()=>{calls++;throw Error('unexpected provider');},posts:async()=>{calls++;throw Error('unexpected provider');}}});
 for(const source of ['manual','backfill','cron','scheduler'] as const){
  await assert.rejects(runtime.sync.run('demo',source,'latest'),/maintenance/);
  await assert.rejects(runtime.sync.start('demo',source,'backfill'),/maintenance/);
 }
 assert.equal(runtime.metadataRefreshAllowed,false);assert.equal(queries,0);assert.equal(calls,0);
 for(const env of [{SYNC_ADMISSION_MODE:'unknown'},{SYNC_ADMISSION_MODE:'paused',SYNC_SCHEDULER_MODE:'internal'}])await assert.rejects(createDataRuntime({env,legacyDatabase:database,provider}));
});

test('an explicitly fenced legacy workspace disables the independent metadata writer',async()=>{
 const database:Database={query:async()=>({rows:[]}),transaction:async work=>work(database.query)};
 const runtime=await createDataRuntime({env:{SYNC_SCHEDULER_MODE:'off',SYNC_WORKSPACE_ID:'11111111-1111-4111-8111-111111111111'},legacyDatabase:database,provider});
 assert.equal(runtime.metadataRefreshAllowed,false);
 await assert.rejects(runtime.sync.run('demo','manual','latest'),/legacy/);
});
