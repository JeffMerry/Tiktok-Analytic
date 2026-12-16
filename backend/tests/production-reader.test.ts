import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './helpers/multiplatformFixture';
import { importLegacyTikTok } from '../src/multiplatform/importTikTok';
import { getOverview } from '../src/services/overviewModel';
import { createProductionReader } from '../src/ops/productionReader';
import { exact, ratio, change } from '../src/ops/exactMetrics';

test('exact arithmetic retains unsafe integers and rational derived values',()=>{
 assert.equal(exact(9007199254740993n),'9007199254740993');
 assert.equal(ratio(1n,3n),0.33);
 assert.equal(ratio(9007199254740993123n,1n),'9007199254740993123.00');
 assert.equal(change('9007199254740994','9007199254740993').difference,1);
});
test('scoped direct reader parity, publication visibility, expiry and operation gate',async()=>{
 const f=await createFixture();try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query(`SELECT id,workspace_id FROM analytics_v2.platform_accounts LIMIT 1`)).rows[0];
  const guarded: typeof f.query = (sql,params) => { assert.doesNotMatch(sql,/legacy_mappings|FROM\\s+(?:public\\.)?(?:channels|videos|video_stats|channel_daily_stats)\\b/i); return f.query(sql,params); };
  const reader=createProductionReader(guarded,{workspaceId:a.workspace_id,accountId:a.id,requiredOperation:'verify'});
  const now=new Date('2026-12-15T00:00:00Z');
  for(const days of [7,30,90]) {
   const actual=await reader.overview('fixture',days,now),legacy=await getOverview('fixture',days,f.query,now);
   assert.deepEqual(actual!.period,legacy!.period);
   assert.deepEqual(actual!.daily,legacy!.daily);
   assert.deepEqual(actual!.cohort,legacy!.cohort);
   assert.equal(actual!.profile.id,a.id);
  }
  const fresh=(await f.query(`INSERT INTO analytics_v2.publications(workspace_id,creator_id,account_id,platform,external_publication_id,source_provider,access_basis,policy_version,published_at) SELECT workspace_id,creator_id,id,platform,'new-no-mapping',source_provider,access_basis,policy_version,'2026-12-14' FROM analytics_v2.platform_accounts WHERE id=$1 RETURNING id`,[a.id])).rows[0];
  const list=await reader.videos('fixture',{},now);
  assert.ok(list!.data.some(v=>v.id===fresh.id&&v.video_id==='new-no-mapping'&&v.views_count===null));
  await f.query(`UPDATE analytics_v2.publication_observations SET views_count=9007199254740993 WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id='old')`);
  const huge=await reader.videos('fixture',{sortBy:'views_count'},now);
  assert.equal(huge!.data[0].views_count,'9007199254740993');
  await f.query(`UPDATE analytics_v2.publication_observations SET views_count=9007199254740993 WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id='recent')`);
  const aggregate=await reader.overview('fixture',7,now);
  assert.equal(aggregate!.cohort.totalViews,'9007199254740993');

  const nullVideo=(await reader.videos('fixture',{},now))!.data.find(v=>v.video_id==='unknown');
  assert.equal(nullVideo!.views_count,null);
  assert.ok(nullVideo!.latest.metric_status);
  await f.query(`UPDATE analytics_v2.publication_observations SET expires_at=$1 WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id='recent')`,[now]);
  assert.equal((await reader.videos('fixture',{},now))!.data.find(v=>v.video_id==='recent')!.latest,null);
  await f.query(`UPDATE analytics_v2.publications SET metadata_expires_at=$1 WHERE id=$2`,[now,fresh.id]);
  assert.equal((await reader.videos('fixture',{},now))!.data.some(v=>v.id===fresh.id),false);
  await assert.rejects(reader.videos('fixture',{limit:101},now));
  await assert.rejects(reader.videos('fixture',{sortBy:'views; DROP TABLE'},now));
  assert.equal(await createProductionReader(f.query,{workspaceId:a.workspace_id,accountId:a.id,requiredOperation:'analytics'}).overview('fixture',7,now),null);
  assert.equal(await createProductionReader(f.query,{workspaceId:'00000000-0000-4000-8000-000000000000',accountId:a.id,requiredOperation:'verify'}).overview('fixture',7,now),null);
  const denied=(await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('tiktok_rapidapi','legacy_backup','deny-reader','["sync"]','2026-01-01','2026-01-01','test denied read') RETURNING id`)).rows[0].id;
  await f.query(`UPDATE analytics_v2.publications SET policy_version=$1 WHERE external_publication_id='old'`,[denied]);
  assert.equal((await reader.videos('fixture',{},now))!.data.some(v=>v.video_id==='old'),false);
  const deniedRun=(await f.query(`INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis) VALUES($1,$2,'tiktok_rapidapi','test','legacy_import',$3,'legacy_backup') RETURNING id`,[a.workspace_id,a.id,denied])).rows[0].id;
  await f.query(`UPDATE analytics_v2.publication_observations SET policy_version=$1,ingestion_run_id=$2 WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id='unknown')`,[denied,deniedRun]);
  assert.equal((await reader.videos('fixture',{},now))!.data.find(v=>v.video_id==='unknown')!.latest,null);
  await f.query(`UPDATE analytics_v2.platform_accounts SET metadata_expires_at=$1 WHERE id=$2`,[now,a.id]);
  assert.equal(await reader.overview('fixture',7,now),null);
 }finally{await f.pg.close();}
});
