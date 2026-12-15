import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importLegacyTikTok } from '../src/multiplatform/importTikTok';
test('rejects invalid options before acquiring connection lock', async () => {
 let calls = 0;
 await assert.rejects(importLegacyTikTok(async () => { calls++; return {rows: []}; }, { sourceInstance: '', backupSha256: 'a'.repeat(64), dryRun: false, policyVersionId: 'bad' }));
 assert.equal(calls, 0);
});

import { createFixture } from './helpers/multiplatformFixture';
const counts = async (query: any) => (await query(`SELECT (SELECT count(*) FROM analytics_v2.workspaces) AS workspaces,(SELECT count(*) FROM analytics_v2.creators) AS creators,(SELECT count(*) FROM analytics_v2.platform_accounts) AS accounts,(SELECT count(*) FROM analytics_v2.publications) AS publications,(SELECT count(*) FROM analytics_v2.account_observations) AS account_stats,(SELECT count(*) FROM analytics_v2.publication_observations) AS video_stats,(SELECT count(*) FROM analytics_v2.ingestion_runs) AS runs,(SELECT count(*) FROM analytics_v2.legacy_mappings) AS mappings,(SELECT count(*) FROM analytics_v2.import_batches) AS batches`)).rows;
test('dry run rolls back scaffolding and all batches; rerun keeps mappings and timestamps', async () => {
 const f = await createFixture();
 try {
  const before = await counts(f.query);
  const dry = await importLegacyTikTok(f.query,{...f,dryRun:true,batchSize:100});
  assert.equal(dry.rejected.length,0); assert.equal(dry.migrated.videos,3);
  assert.deepEqual(await counts(f.query),before);
  const first = await importLegacyTikTok(f.query,{...f,dryRun:false,batchSize:100});
  assert.equal(first.rejected.length,0);
  const mappings = (await f.query('SELECT * FROM analytics_v2.legacy_mappings ORDER BY entity,legacy_id')).rows;
  const durable = await counts(f.query);
  const again = await importLegacyTikTok(f.query,{...f,dryRun:false});
  assert.deepEqual(again.migrated,{}); assert.deepEqual(await counts(f.query),durable);
  assert.deepEqual((await f.query('SELECT * FROM analytics_v2.legacy_mappings ORDER BY entity,legacy_id')).rows,mappings);
  assert.equal((await f.query("SELECT duration_ms::text FROM analytics_v2.publications WHERE external_publication_id='old'")).rows[0].duration_ms,'12000');
  assert.equal((await f.query('SELECT count(*)::int AS n FROM analytics_v2.publication_observations o JOIN analytics_v2.legacy_mappings m ON m.target_id=o.id JOIN video_stats s ON s.id::text=m.legacy_id WHERE o.fetched_at IS DISTINCT FROM s.fetched_at OR o.observed_at IS DISTINCT FROM s.fetched_at')).rows[0].n,0);
  await assert.rejects(importLegacyTikTok(f.query,{...f,backupSha256:'b'.repeat(64),dryRun:false}),/checksum mismatch/);
 } finally { await f.pg.close(); }
});
test('failure before checkpoint rolls back batch and retry completes without duplicates', async () => {
 const f=await createFixture(); let fault=true;
 try {
  const wrapped = (async (sql:string,params?:unknown[]) => { if(fault && sql.startsWith('UPDATE analytics_v2.import_batches SET high_water')) { fault=false; throw new Error('injected checkpoint failure'); } return f.query(sql,params); }) as typeof f.query;
  await assert.rejects(importLegacyTikTok(wrapped,{...f,dryRun:false}),/injected/);
  assert.equal((await f.query('SELECT count(*)::int n FROM analytics_v2.platform_accounts')).rows[0].n,0);
  const result=await importLegacyTikTok(f.query,{...f,dryRun:false}); assert.equal(result.migrated.channels,1);
 } finally { await f.pg.close(); }
});
test('invalid counter and missing fetched time reject atomically with safe reasons',async()=>{
 const f=await createFixture();
 try {
  await f.query("INSERT INTO video_stats(id,video_id,views,fetched_at) VALUES (900,1,-1,now()),(901,1,1,NULL)");
  const result=await importLegacyTikTok(f.query,{...f,dryRun:false});
  assert.deepEqual(result.rejected.map(x=>[x.legacyId,x.reason]),[['900','invalid_counter'],['901','missing_timestamp']]);
  assert.equal((await f.query("SELECT count(*)::int n FROM analytics_v2.legacy_mappings WHERE entity='video_stats' AND legacy_id IN ('900','901')")).rows[0].n,0);
 } finally { await f.pg.close(); }
});
test('preserves NULL created_at and policy retention; changed source fails without overwrite',async()=>{
 const f=await createFixture();
 try {
  await f.query('UPDATE channels SET created_at=NULL');
  await f.query('UPDATE videos SET created_at=NULL WHERE id=1');
  const p=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference) VALUES('tiktok_rapidapi','legacy_backup','retention','["import","verify"]',30,now(),now(),'fixture') RETURNING id`)).rows[0].id;
  await importLegacyTikTok(f.query,{...f,policyVersionId:p,dryRun:false});
  assert.equal((await f.query('SELECT created_at FROM analytics_v2.platform_accounts')).rows[0].created_at,null);
  assert.equal((await f.query("SELECT created_at FROM analytics_v2.publications WHERE external_publication_id='old'")).rows[0].created_at,null);
  assert.equal((await f.query("SELECT count(*)::int n FROM analytics_v2.publication_observations WHERE expires_at IS DISTINCT FROM fetched_at+interval '30 days'")).rows[0].n,0);
  await f.query("UPDATE channels SET display_name='Changed' WHERE id=1");
  await assert.rejects(importLegacyTikTok(f.query,{...f,policyVersionId:p,dryRun:false}),/fingerprint mismatch/);
  assert.equal((await f.query('SELECT display_name FROM analytics_v2.platform_accounts')).rows[0].display_name,'Fixture');
 } finally { await f.pg.close(); }
});
