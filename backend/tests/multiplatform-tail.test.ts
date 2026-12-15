import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {reconcileLegacyTail} from '../src/multiplatform/reconcileLegacyTail';
import {verifyLegacyTikTok} from '../src/multiplatform/verifyTikTok';

test('tail preserves historical observations, maps new clips, and repeats without changes',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const account=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const o={...f,workspaceId:account.workspace_id,accountId:account.id};
  await f.query("INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'paused')",[o.workspaceId,o.accountId]);
  const prior=(await f.query("SELECT * FROM analytics_v2.legacy_mappings WHERE entity='channel_daily_stats' ORDER BY legacy_id::int LIMIT 1")).rows[0];
  const old=(await f.query('SELECT * FROM analytics_v2.account_observations WHERE id=$1',[prior.target_id])).rows[0];
  await f.query("UPDATE channels SET display_name='Tail metadata'; UPDATE channel_daily_stats SET followers=9999 WHERE id=(SELECT min(id) FROM channel_daily_stats); INSERT INTO videos(id,channel_id,video_id,caption,duration,posted_at,created_at) VALUES(9,1,'tail','New tail',2,'2026-12-14','2026-12-14'); INSERT INTO video_stats(video_id,views,likes,comments,shares,favorites,fetched_at) VALUES(9,99,3,1,0,NULL,'2026-12-14')");
  const first=await reconcileLegacyTail(f.query,o);
  assert.equal(first.updated,2);assert.equal(first.inserted,2);
  const current=(await f.query("SELECT * FROM analytics_v2.legacy_mappings WHERE entity='channel_daily_stats' AND legacy_id=$1",[prior.legacy_id])).rows[0];
  assert.notEqual(current.target_id,prior.target_id);
  assert.deepEqual((await f.query('SELECT * FROM analytics_v2.account_observations WHERE id=$1',[prior.target_id])).rows[0],old);
  assert.equal((await f.query('SELECT account_observation_id FROM analytics_v2.legacy_observation_revisions')).rows[0].account_observation_id,prior.target_id);
  const again=await reconcileLegacyTail(f.query,o);assert.equal(again.inserted,0);assert.equal(again.updated,0);
  const verification=await verifyLegacyTikTok(f.query,f.sourceInstance,new Date('2026-12-15T00:00:00Z'));
  assert.deepEqual(verification.mismatches,[]);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership')).rows[0].writer,'paused');
 } finally {await f.pg.close();}
});

test('tail rejects active leases and rolls back all changes on invalid counters',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const o={...f,workspaceId:a.workspace_id,accountId:a.id};
  await f.query("INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'paused')",[o.workspaceId,o.accountId]);
  await f.query("INSERT INTO channel_sync_state(username,lease_expires_at) VALUES('fixture',now()+interval '1 minute')");
  await assert.rejects(reconcileLegacyTail(f.query,o),/lease still active/);
  await f.query("UPDATE channel_sync_state SET lease_expires_at=NULL; UPDATE channels SET display_name='Must roll back'; UPDATE video_stats SET views=-1 WHERE id=(SELECT min(id) FROM video_stats)");
  await assert.rejects(reconcileLegacyTail(f.query,o),/invalid_counter/);
  assert.equal((await f.query('SELECT display_name FROM analytics_v2.platform_accounts')).rows[0].display_name,'Fixture');
  assert.equal((await f.query('SELECT count(*)::int n FROM analytics_v2.legacy_observation_revisions')).rows[0].n,0);
 } finally {await f.pg.close();}
});


test('tail archives every UUID when identical source fingerprints recur',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query('SELECT * FROM analytics_v2.platform_accounts')).rows[0];
  const o={...f,workspaceId:a.workspace_id,accountId:a.id};
  await f.query("INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'paused')",[o.workspaceId,o.accountId]);
  const original=(await f.query('SELECT id,followers FROM channel_daily_stats ORDER BY id LIMIT 1')).rows[0];
  const map=async()=> (await f.query("SELECT * FROM analytics_v2.legacy_mappings WHERE entity='channel_daily_stats' AND legacy_id=$1",[String(original.id)])).rows[0];
  const first=await map();
  const targets=[first.target_id];
  for(const followers of [original.followers+1,original.followers,original.followers+2,original.followers+3]) {
   await f.query('UPDATE channel_daily_stats SET followers=$1 WHERE id=$2',[followers,original.id]);
   const report=await reconcileLegacyTail(f.query,o);assert.equal(report.updated,1);
   const current=await map();targets.push(current.target_id);
   if(followers===original.followers) assert.equal(current.source_fingerprint,first.source_fingerprint);
   assert.deepEqual((await verifyLegacyTikTok(f.query,f.sourceInstance,new Date('2026-12-15T00:00:00Z'))).mismatches,[]);
  }
  assert.equal(new Set(targets).size,5);
  const history=(await f.query('SELECT account_observation_id FROM analytics_v2.legacy_observation_revisions')).rows.map(r=>r.account_observation_id);
  assert.deepEqual(new Set(history),new Set(targets.slice(0,-1)));
  assert.equal((await f.query('SELECT count(*)::int n FROM analytics_v2.account_observations WHERE id=ANY($1::uuid[])',[targets])).rows[0].n,5);
  const repeat=await reconcileLegacyTail(f.query,o);assert.equal(repeat.updated,0);assert.equal(repeat.inserted,0);
 } finally {await f.pg.close();}
});
