import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {PGlite} from '@electric-sql/pglite';import {applyMigrations} from '../src/services/migrations';import type {DatabaseQuery} from '../src/config/db';
import {inventory} from '../src/multiplatform/backup';
test('operational migration backfills only evidenced progress, redacts errors and preserves public business data',async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'operational-migration-')),source=path.resolve(__dirname,'../supabase/migrations'),pg=new PGlite();
 const query=(async(sql:string,params?:unknown[])=>params?pg.query(sql,params):(await pg.exec(sql)).at(-1)??{rows:[]}) as DatabaseQuery;
 try{
  for(const name of fs.readdirSync(source))if(name!=='20261218000000_operational_state.sql')fs.copyFileSync(path.join(source,name),path.join(temp,name));
  await applyMigrations(query,temp);
  await query(`INSERT INTO analytics_v2.workspaces(id,name) VALUES('10000000-0000-4000-8000-000000000001','Unit');
   INSERT INTO analytics_v2.creators(id,workspace_id,display_name) VALUES('10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Unit');
   INSERT INTO analytics_v2.platform_accounts(id,workspace_id,creator_id,platform,current_handle,identity_status) VALUES('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','tiktok','unit','handle_only');
   INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('10000000-0000-4000-8000-000000000004','fixture','synthetic','unit','["sync"]',now(),now(),'unit');
   INSERT INTO analytics_v2.ingestion_runs(id,workspace_id,account_id,provider,source,mode,policy_version,access_basis,error_code) SELECT ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','fixture','unit','sync','10000000-0000-4000-8000-000000000004','synthetic','secret=unit-key' FROM generate_series(10,11)n;
   INSERT INTO analytics_v2.account_sync_state(workspace_id,account_id,provider,cursor) VALUES('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','fixture','{"run_pages":{"10000000-0000-4000-8000-000000000010":3},"run_sweeps":{"10000000-0000-4000-8000-000000000010":false},"run_errors":{"10000000-0000-4000-8000-000000000010":"secret payload"}}');`);
  const business=()=>inventory(query).then(v=>v.tables.filter(t=>t.name.startsWith('public.')&&t.name!=='public.app_schema_migrations'));
  const before=await business();assert.deepEqual(await applyMigrations(query),['20261218000000_operational_state.sql']);
  const rows=(await query('SELECT pages_processed,sweep_completed,videos_processed,error_code,error_message_safe FROM analytics_v2.ingestion_runs ORDER BY id')).rows;
  assert.equal(rows[0].pages_processed,3);assert.equal(rows[0].sweep_completed,false);assert.equal(rows[0].videos_processed,null);assert.equal(rows[1].pages_processed,null);assert.equal(rows[0].error_code,'SYNC_FAILED');assert.doesNotMatch(JSON.stringify(rows),/secret/);
  assert.equal((await query('SELECT cursor FROM analytics_v2.account_sync_state')).rows[0].cursor.run_errors,undefined);assert.deepEqual(await business(),before);
 }finally{await pg.close();for(const name of fs.readdirSync(temp))fs.unlinkSync(path.join(temp,name));fs.rmdirSync(temp);}
});
