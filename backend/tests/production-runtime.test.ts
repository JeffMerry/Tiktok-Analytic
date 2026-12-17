import {test} from 'node:test';
import assert from 'node:assert/strict';
import {productionRuntimeFixture} from './helpers/productionRuntimeFixture';
import {createProductionRuntime} from '../src/ops/productionRuntime';
import {verifyProductionWriterContext} from '../src/ops/productionWriterContext';
import {verifyProductionContext} from '../src/ops/productionContext';
import {readSyncConfig} from '../src/services/syncConfig';
import {SyncError} from '../src/services/syncTypes';
import {inventory} from '../src/multiplatform/backup';
const config={...readSyncConfig({SYNC_SCHEDULER_MODE:'off'}),delayMs:0};
const profile={username:'fixture',displayName:'Unit',avatarUrl:'',isVerified:false,followers:50,likes:100,videoCount:0};
function provider(username:string){let calls=0;return {profile:async()=>{calls++;return {...profile,username};},posts:async()=>{calls++;return {videos:[],nextCursor:null};},calls:()=>calls};}
const reservation={reserveRequest:async()=>{}};

test('writer capability requires separate approval; read-only and forged contexts cannot become runtimes',async()=>{
 const f=await productionRuntimeFixture();try{
  let connects=0;
  await assert.rejects(verifyProductionWriterContext(f.config,{} as any,async()=>{connects++;return f.connection;}),/APPROVAL_REQUIRED/);assert.equal(connects,0);
  const readOnly=await verifyProductionContext(f.config,async()=>f.connection);
  assert.throws(()=>createProductionRuntime(readOnly as any,f.binding,provider(f.username),config,reservation),/CONTEXT_REQUIRED/);
  await readOnly.close();
  assert.throws(()=>createProductionRuntime({kind:'production-writer',...f.binding} as any,f.binding,provider(f.username),config,reservation),/CONTEXT_REQUIRED/);
 }finally{await f.pg.close();}
});

test('bound runtime reserves before every fake dispatch, saves v2 and leaves public business rows unchanged',async()=>{
 const f=await productionRuntimeFixture();try{
  const context=await f.context(),p=provider(f.username);const events:string[]=[];
  const before=(await inventory(f.query)).tables.filter(t=>t.name.startsWith('public.'));
  const runtime=createProductionRuntime(context,f.binding,{profile:async()=>{events.push('profile');return p.profile();},posts:async()=>{events.push('posts');return p.posts();}},config,{reserveRequest:async request=>{assert.equal(request.accountId,f.binding.accountId);assert.equal(request.releaseSha,f.config.release.sha);events.push('reserve');}});
  assert.equal(runtime.metadataRefreshAllowed,false);
  assert.equal((await runtime.run(f.username,'manual','latest')).run?.status,'succeeded');
  assert.deepEqual(events,['reserve','profile','reserve','posts']);assert.equal(p.calls(),2);
  assert.deepEqual((await inventory(f.query)).tables.filter(t=>t.name.startsWith('public.')),before);
  await runtime.close();assert.equal(f.closed(),1);
 }finally{await f.pg.close();}
});

test('account, scheduler and missing reservation are rejected before dispatch',async()=>{
 const f=await productionRuntimeFixture();try{
  const c=await f.context(),p=provider(f.username);
  assert.throws(()=>createProductionRuntime(c,{...f.binding,accountId:f.binding.workspaceId},p,config,reservation),/BINDING_MISMATCH/);
  assert.throws(()=>createProductionRuntime(c,f.binding,p,{...config,schedulerMode:'internal'},reservation),/SCHEDULER/);
  assert.throws(()=>createProductionRuntime(c,f.binding,p,config,{} as any),/RESERVATION_REQUIRED/);
  const runtime=createProductionRuntime(c,f.binding,p,config,reservation);
  await assert.rejects(runtime.run('other','manual','latest'),/ACCOUNT_MISMATCH/);
  await assert.rejects(runtime.run(f.username,'cron','latest'),/SCHEDULER/);
  await assert.rejects(runtime.start(f.username,'scheduler','latest'),/SCHEDULER/);
  await assert.rejects(runtime.run(f.username,undefined as any,'latest'),/SCHEDULER/);
  await assert.rejects(runtime.start(f.username,'manual',undefined as any),/MODE_INVALID/);
  assert.equal(p.calls(),0);await runtime.close();
 }finally{await f.pg.close();}
});

test('staging checkpoint and changed migration ledger block the writer before any provider call',async()=>{
 const f=await productionRuntimeFixture();try{
  const c=await f.context(),p=provider(f.username),runtime=createProductionRuntime(c,f.binding,p,config,reservation);
  await f.query(`UPDATE analytics_v2.writer_ownership SET checkpoint=checkpoint||'{"stage_only":true}'::jsonb WHERE account_id=$1`,[f.binding.accountId]);
  await assert.rejects(runtime.run(f.username,'manual','latest'),/BINDING_CHANGED/);
  await f.query(`UPDATE analytics_v2.writer_ownership SET checkpoint=checkpoint-'stage_only' WHERE account_id=$1`,[f.binding.accountId]);
  await f.query(`UPDATE public.app_schema_migrations SET checksum='unit-changed' WHERE version=$1`,[f.config.release.migrations[0].version]);
  await assert.rejects(runtime.run(f.username,'manual','latest'),/MIGRATIONS_CHANGED/);assert.equal(p.calls(),0);await runtime.close();
 }finally{await f.pg.close();}
});

test('quota denial after profile prevents the next dispatch and records partial progress',async()=>{
 const f=await productionRuntimeFixture();try{
  const c=await f.context(),p=provider(f.username);let reservations=0;
  const runtime=createProductionRuntime(c,f.binding,p,config,{reserveRequest:async()=>{if(++reservations===2)throw new SyncError('QUOTA_EXHAUSTED','Quota exhausted');}});
  const result=await runtime.run(f.username,'manual','latest');assert.equal(result.run?.status,'partial');assert.equal(result.run?.error_code,'QUOTA_EXHAUSTED');assert.equal(p.calls(),1);assert.equal(reservations,2);await runtime.close();
 }finally{await f.pg.close();}
});

test('expiry during reservation stops dispatch and releases local worker bookkeeping',async()=>{
 const f=await productionRuntimeFixture();try{
  const c=await f.context(),p=provider(f.username);
  const runtime=createProductionRuntime(c,f.binding,p,config,{reserveRequest:async()=>{f.setNow('2026-12-18T00:00:00Z');}});
  await assert.rejects(runtime.run(f.username,'manual','latest'),/APPROVAL_EXPIRED/);assert.equal(p.calls(),0);await runtime.close();assert.equal(f.closed(),1);
 }finally{await f.pg.close();}
});

test('replaced lease during reservation fences the old worker before provider dispatch',async()=>{
 const f=await productionRuntimeFixture();try{
  const c=await f.context(),p=provider(f.username);
  const runtime=createProductionRuntime(c,f.binding,p,config,{reserveRequest:async()=>{await f.query(`UPDATE analytics_v2.writer_ownership SET lease_token=gen_random_uuid() WHERE account_id=$1`,[f.binding.accountId]);}});
  await assert.rejects(runtime.run(f.username,'manual','latest'),/แทนที่/);assert.equal(p.calls(),0);await runtime.close();
 }finally{await f.pg.close();}
});

test('a second worker pauses admission while the existing lease drains; no resume shortcut',async()=>{
 const f=await productionRuntimeFixture();try{
  const first=await f.context(),second=await f.context();let release!:()=>void,entered!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
  const p=provider(f.username),worker=createProductionRuntime(first,f.binding,{profile:async()=>{entered();await waiting;return {...profile,username:f.username};},posts:p.posts},config,reservation);
  const control=createProductionRuntime(second,f.binding,provider(f.username),config,reservation);
  const running=worker.run(f.username,'manual','latest');await started;
  assert.deepEqual(await control.pause(),{paused:true,drained:false});
  await assert.rejects(control.run(f.username,'manual','latest'),/กำลัง/);
  await assert.rejects(worker.close(),/NOT_DRAINED/);release();
  assert.equal((await running).run?.status,'succeeded');assert.deepEqual(await control.pause(),{paused:true,drained:true});
  await assert.rejects(control.start(f.username,'manual','backfill'),/กำลัง/);
  assert.equal((control as any).resume,undefined);await worker.close();await control.close();
 }finally{await f.pg.close();}
});


test('expiry during a write rolls back the transaction and cannot be extended by mutating input approval',async()=>{
 const f=await productionRuntimeFixture();try{
  const raw=f.connection.query;
  f.connection.query=(async(sql:string,params?:unknown[])=>{
   const result=await raw(sql,params);
   if(sql.startsWith('UPDATE public.channels'))f.setNow('2026-12-18T00:00:00Z');
   return result;
  }) as typeof raw;
  const context=await f.context();
  f.approval.expiresAt='2027-01-01T00:00:00Z';f.config.approval.expiresAt='2027-01-01T00:00:00Z';
  const before=await inventory(f.query);
  await context.query('BEGIN');
  await assert.rejects(context.query("UPDATE public.channels SET display_name='must rollback'"),/APPROVAL_EXPIRED/);
  assert.deepEqual(await inventory(f.query),before);await context.close();
 }finally{await f.pg.close();}
});

test('provider account mismatch cannot save profile observations',async()=>{
 const f=await productionRuntimeFixture();try{
  const context=await f.context();let posts=0;
  const runtime=createProductionRuntime(context,f.binding,{profile:async()=>({...profile,username:'other'}),posts:async()=>{posts++;return {videos:[],nextCursor:null};}},config,reservation);
  const result=await runtime.run(f.username,'manual','latest');assert.equal(result.run?.error_code,'PROVIDER_ACCOUNT_MISMATCH');assert.equal(result.run?.profile_saved,false);assert.equal(posts,0);await runtime.close();
 }finally{await f.pg.close();}
});
