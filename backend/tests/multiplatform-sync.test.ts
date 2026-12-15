import test from 'node:test';
import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';
import {runCutoverRehearsal} from '../src/multiplatform/cutover';
import {TikTokWriter} from '../src/multiplatform/tiktokWriter';

test('account ownership, policy, atomic page failures, retry and lost lease',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query),writer=new TikTokWriter(f.query);
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND expires_at=fetched_at+interval '30 days'`,[r.workspaceId])).rows[0].n,1);
  const policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  const options={workspaceId:r.workspaceId,accountId:r.accountId,provider:'fixture',accessBasis:'synthetic',policyVersion:policy};
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2' WHERE account_id=$1`,[r.accountId]);
  await assert.rejects(writer.acquire({...options,provider:'tiktok_rapidapi',accessBasis:'legacy_backup',policyVersion:f.policyVersionId}),/Policy/);
  const c=await writer.acquire(options);
  await f.query(`INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('other-fixture','synthetic','other','["sync"]',now(),now(),'fixture')`);
  const other=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='other-fixture'`)).rows[0].id;
  await assert.rejects(writer.acquire({...options,provider:'other-fixture',policyVersion:other}));
  await writer.saveProfile(c,{username:'ignored',displayName:'Profile before quota failure',avatarUrl:'',isVerified:false,followers:40,likes:50,videoCount:2});
  await assert.rejects(writer.acquire(options),/กำลัง/);
  const video={videoId:'retry',caption:'Retry',coverUrl:'',duration:1,postedAt:new Date(),views:1,likes:1,comments:0,shares:0,favorites:0};
  await assert.rejects(writer.commitPage(c,{videos:[video,{...video,videoId:'invalid',views:-1}],nextCursor:'bad'},'page'));
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM analytics_v2.publications WHERE external_publication_id='retry'`)).rows[0].n,0);
  const cursor=(await f.query('SELECT cursor FROM analytics_v2.account_sync_state WHERE active_run_id=$1',[c.runId])).rows[0].cursor;
  assert.equal(cursor.older_cursor,'fixture-next');
  await writer.commitPage(c,{videos:[video],nextCursor:'good'},'page');
  const firstMetadata=(await f.query(`SELECT metadata_fetched_at,metadata_expires_at FROM analytics_v2.publications WHERE external_publication_id='retry'`)).rows[0];
  await writer.commitPage(c,{videos:[video],nextCursor:'good'},'page');
  assert.deepEqual((await f.query(`SELECT metadata_fetched_at,metadata_expires_at FROM analytics_v2.publications WHERE external_publication_id='retry'`)).rows[0],firstMetadata);
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM analytics_v2.publication_observations WHERE ingestion_run_id=$1`,[c.runId])).rows[0].n,1);
  await writer.commitPage(c,{videos:[{...video,views:2}],nextCursor:'newer'},'next-page');
  await writer.commitPage(c,{videos:[video],nextCursor:'good'},'page');
  assert.equal((await f.query('SELECT cursor FROM analytics_v2.account_sync_state WHERE active_run_id=$1',[c.runId])).rows[0].cursor.older_cursor,'newer');
  const provider={posts:async()=>{throw Object.assign(new Error('Fixture quota failure'),{status:429});}};
  await assert.rejects(provider.posts(),/Fixture quota failure/);
  await writer.finish(c,'partial','HTTP_429');
  assert.equal((await f.query(`SELECT count(*)::int AS n FROM analytics_v2.account_observations WHERE ingestion_run_id=$1`,[c.runId])).rows[0].n,1);
  assert.equal((await f.query('SELECT status,error_code FROM analytics_v2.ingestion_runs WHERE id=$1',[c.runId])).rows[0].error_code,'HTTP_429');
  const lost=await writer.acquire(options);
  await f.query(`UPDATE analytics_v2.writer_ownership SET lease_expires_at=now()-interval '1 second' WHERE account_id=$1`,[r.accountId]);
  await assert.rejects(writer.commitPage(lost,{videos:[video],nextCursor:'lost'},'lost'),/หมดอายุ/);
  await assert.rejects(writer.finish(lost,'success'),/หมดอายุ/);
 } finally {await f.pg.close();}
});
