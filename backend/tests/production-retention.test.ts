import {test} from 'node:test';import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {purgeRetentionBatch} from '../src/ops/retentionWorker';import {createProductionReader} from '../src/ops/productionReader';
import {inventory,purgeExpiredRestoredData} from '../src/multiplatform/backup';

test('reader/image reject expired policy while purge is stopped, including NULL row expiry',async()=>{
 const f=await createFixture();try{
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts LIMIT 1')).rows[0];
  const expired=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference,expires_at) VALUES('tiktok_rapidapi','legacy_backup','expired','["verify"]','2026-01-01','2026-01-01','unit','2026-12-14') RETURNING id`)).rows[0].id;
  await f.query(`UPDATE analytics_v2.platform_accounts SET policy_version=$2,avatar_url='https://p16.tiktokcdn.com/unit',metadata_expires_at=NULL WHERE id=$1`,[a.id,expired]);
  const reader=createProductionReader(f.query,{workspaceId:a.workspace_id,accountId:a.id,requiredOperation:'verify'}),now=new Date('2026-12-15');
  assert.equal(await reader.overview('fixture',7,now),null);assert.equal(await reader.videos('fixture',{},now),null);assert.equal(await reader.image('https://p16.tiktokcdn.com/unit',now),null);
  assert.ok((await f.query('SELECT count(*)::int n FROM analytics_v2.account_observations')).rows[0].n>0);
 }finally{await f.pg.close();}
});

test('bounded purge cleans mappings/revisions/edges and preserves manual notes plus public rows',async()=>{
 const f=await createFixture();try{
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  await f.query(`UPDATE analytics_v2.account_observations SET expires_at='2026-12-14';UPDATE analytics_v2.publications SET metadata_expires_at='2026-12-14';UPDATE analytics_v2.publication_observations SET expires_at='2030-01-01';
   UPDATE analytics_v2.platform_accounts SET metadata_expires_at='2026-12-14',lookup_locator='manual',current_handle=NULL,display_name=NULL,avatar_url=NULL,is_verified=true;
   INSERT INTO analytics_v2.content_groups(workspace_id,creator_id,name,notes) SELECT workspace_id,creator_id,'Manual','Keep team notes' FROM analytics_v2.platform_accounts;
   INSERT INTO analytics_v2.content_group_items(workspace_id,creator_id,content_group_id,publication_id,matched_by) SELECT p.workspace_id,p.creator_id,g.id,p.id,'operator' FROM analytics_v2.publications p JOIN analytics_v2.content_groups g ON g.workspace_id=p.workspace_id;`);
  const before=(await inventory(f.query)).tables.filter(t=>t.name.startsWith('public.'));
  const first=await purgeRetentionBatch(f.query,{limit:2,now:new Date('2026-12-15')});assert.equal(first.counts.account_observations,2);assert.ok(Object.values(first.counts).every(n=>n<=2));
  await purgeExpiredRestoredData(f.query,new Date('2026-12-15'));
  for(const table of ['account_observations','publication_observations','publications','content_group_items','legacy_observation_revisions'])assert.equal((await f.query(`SELECT count(*)::int n FROM analytics_v2.${table}`)).rows[0].n,0);
  assert.equal((await f.query('SELECT notes FROM analytics_v2.content_groups')).rows[0].notes,'Keep team notes');
  const account=(await f.query('SELECT current_handle,lookup_locator FROM analytics_v2.platform_accounts')).rows[0];assert.equal(account.current_handle,null);assert.equal(account.lookup_locator,'manual');
  assert.equal((await f.query('SELECT is_verified FROM analytics_v2.platform_accounts')).rows[0].is_verified,null);
  assert.deepEqual((await inventory(f.query)).tables.filter(t=>t.name.startsWith('public.')),before);
 }finally{await f.pg.close();}
});

test('purge failure rolls back deleted data and heartbeat together',async()=>{
 const f=await createFixture();try{
  await importLegacyTikTok(f.query,{...f,dryRun:false});await f.query(`UPDATE analytics_v2.account_observations SET expires_at='2026-01-01'`);
  const before=await inventory(f.query);
  const broken=(async(sql:string,params?:unknown[])=>{if(sql.startsWith('DELETE FROM analytics_v2.account_observations'))throw Error('unit');return f.query(sql,params);}) as typeof f.query;
  await assert.rejects(purgeRetentionBatch(broken,{limit:2,now:new Date('2026-12-15')}));assert.deepEqual(await inventory(f.query),before);
 }finally{await f.pg.close();}
});
