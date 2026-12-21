import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {applyMigrations} from '../src/services/migrations';
import {inventory} from '../src/multiplatform/backup';
import {applyVerifiedMigrations,assertTransactionalMigration,readMigrationManifest} from '../src/ops/migrationVerification';
import type {DatabaseQuery} from '../src/config/db';

test('the real migration chain upgrades the observed legacy ledger without changing TikTok data', async () => {
 const source=path.join(__dirname,'../supabase/migrations');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'analytics-migration-rehearsal-'));
 const pg=new PGlite();
 const query=(async(sql:string,params?:unknown[])=>params?pg.query(sql,params):(await pg.exec(sql)).at(-1)??{rows:[]}) as DatabaseQuery;
 try {
  const manifest=readMigrationManifest(source);
  for(const {version} of manifest.slice(0,3)) fs.copyFileSync(path.join(source,version),path.join(directory,version));
  await applyMigrations(query,directory);
  await query("INSERT INTO channels(id,username) VALUES(1,'fixture'); INSERT INTO videos(id,channel_id,video_id) VALUES(1,1,'legacy'); INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date) VALUES(1,40,100,1,'2026-12-20'); INSERT INTO video_stats(video_id,views) VALUES(1,500);");
  const baseline=await inventory(query);
  for(const {version} of manifest.slice(3)) fs.copyFileSync(path.join(source,version),path.join(directory,version));
  const newTables=[
   'workspaces','workspace_members','creators','source_policy_versions','platform_accounts','publications',
   'content_groups','content_group_items','ingestion_runs','account_observations','publication_observations',
   'account_sync_state','legacy_mappings','import_batches','writer_ownership','legacy_observation_revisions',
   'provider_budgets','request_reservations','retention_checkpoints','collector_schedule_days',
  ].map(name=>'analytics_v2.'+name);
  const applied=await applyVerifiedMigrations(query,{baseline,directory,approvedMigrations:manifest,approvedNewTables:newTables});
  assert.equal(applied.businessDataUnchanged,true);
  assert.deepEqual(applied.ledgerAdded,manifest.slice(3));
  assert.deepEqual(applied.newEmptyTables,newTables.sort());
  assert.equal((await query("SELECT to_regclass('analytics_v2.collector_daily_publication') IS NOT NULL AS ready")).rows[0].ready,true);
  assert.equal((await query('SELECT followers FROM channel_daily_stats')).rows[0].followers,40);
  assert.equal((await query('SELECT views FROM video_stats')).rows[0].views,500);
  const replay=await applyVerifiedMigrations(query,{baseline:await inventory(query),directory,approvedMigrations:manifest});
  assert.deepEqual(replay.applied,[]);
  const foundation=manifest[3];
  const modified=fs.readFileSync(path.join(source,foundation.version),'utf8')+'\n-- altered content';
  assert.throws(()=>assertTransactionalMigration(modified,foundation),/NONTRANSACTIONAL/);
  assert.throws(()=>assertTransactionalMigration('CREATE FUNCTION test() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;'),/NONTRANSACTIONAL/);
 } finally {
  await pg.close();
  for(const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory,file));
  fs.rmdirSync(directory);
 }
});
async function fixture(){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'verified-migration-')),pg=new PGlite();
 const query=(async(sql:string,params?:unknown[])=>params?pg.query(sql,params):(await pg.exec(sql)).at(-1)??{rows:[]}) as DatabaseQuery;
 const first=path.join(directory,'20261213000000_initial.sql'),second=path.join(directory,'20261213010000_additive.sql');
 fs.writeFileSync(first,"CREATE TABLE business(id integer PRIMARY KEY,value text); INSERT INTO business VALUES(1,'unchanged'); CREATE TABLE control_state(id integer PRIMARY KEY,value text); INSERT INTO control_state VALUES(1,'unchanged');");
 await applyMigrations(query,directory);
 const baseline=await inventory(query);
 return {directory,pg,query,first,second,baseline,close:async()=>{await pg.close();for(const file of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,file));fs.rmdirSync(directory);}};
}
test('verified migration accepts exactly approved ledger additions and empty new tables, then is idempotent',async()=>{
 const f=await fixture();try{
  fs.writeFileSync(f.second,'CREATE TABLE new_control(id integer);');
  const manifest=readMigrationManifest(f.directory);
  const report=await applyVerifiedMigrations(f.query,{baseline:f.baseline,directory:f.directory,approvedMigrations:manifest,approvedNewTables:['public.new_control']});
  assert.equal(report.businessDataUnchanged,true);assert.deepEqual(report.ledgerAdded,[manifest[1]]);assert.deepEqual(report.applied,[manifest[1].version]);
  assert.deepEqual((await f.query('SELECT * FROM business')).rows,[{id:1,value:'unchanged'}]);
  const replay=await applyVerifiedMigrations(f.query,{baseline:await inventory(f.query),directory:f.directory,approvedMigrations:manifest});
  assert.deepEqual(replay.applied,[]);assert.deepEqual(replay.ledgerAdded,[]);
 }finally{await f.close();}
});
for(const [label,sql,newTables] of [
 ['business mutation',"UPDATE business SET value='changed';",[]],
 ['control mutation',"UPDATE control_state SET value='changed';",[]],
 ['ledger checksum mutation',"UPDATE app_schema_migrations SET checksum='changed';",[]],
 ['ledger timestamp mutation',"UPDATE app_schema_migrations SET applied_at=applied_at+interval '1 second';",[]],
 ['extra ledger row',"INSERT INTO app_schema_migrations(version,checksum) VALUES('rogue','changed');",[]],
 ['unapproved table','CREATE TABLE unexpected(id integer);',[]],
 ['data in approved table','CREATE TABLE new_control(id integer); INSERT INTO new_control VALUES(1);',['public.new_control']],
] as const)test(`${label} rolls back SQL and new ledger rows`,async()=>{
 const f=await fixture();try{
  fs.writeFileSync(f.second,sql);
  await assert.rejects(applyVerifiedMigrations(f.query,{baseline:f.baseline,directory:f.directory,approvedMigrations:readMigrationManifest(f.directory),approvedNewTables:[...newTables]}));
  assert.deepEqual(await inventory(f.query),f.baseline);
 }finally{await f.close();}
});
test('unapproved file/checksum fails before any query and changed applied migration cannot pass',async()=>{
 const f=await fixture();try{
  fs.writeFileSync(f.second,'CREATE TABLE new_control(id integer);');const manifest=readMigrationManifest(f.directory);let calls=0;
  const mismatch=structuredClone(manifest);mismatch[1].checksum='a'.repeat(64);
  await assert.rejects(applyVerifiedMigrations(async()=>{calls++;return {rows:[]};},{baseline:f.baseline,directory:f.directory,approvedMigrations:mismatch}));assert.equal(calls,0);
  fs.writeFileSync(f.first,fs.readFileSync(f.first,'utf8')+'\n-- changed');
  await assert.rejects(applyVerifiedMigrations(f.query,{baseline:f.baseline,directory:f.directory,approvedMigrations:readMigrationManifest(f.directory),approvedNewTables:['public.new_control']}),/UNAPPROVED_EXISTING_MIGRATION/);
  assert.deepEqual(await inventory(f.query),f.baseline);
 }finally{await f.close();}
});

test('transaction escape and nontransactional sequence changes are rejected before migration SQL',async()=>{
 for(const sql of ["COMMIT; UPDATE business SET value='changed'; BEGIN;",'SELECT setval(\'business_id_seq\',999);']){
  const f=await fixture();try{fs.writeFileSync(f.second,sql);await assert.rejects(applyVerifiedMigrations(f.query,{baseline:f.baseline,directory:f.directory,approvedMigrations:readMigrationManifest(f.directory)}),/NONTRANSACTIONAL/);assert.deepEqual(await inventory(f.query),f.baseline);}finally{await f.close();}
 }
});
