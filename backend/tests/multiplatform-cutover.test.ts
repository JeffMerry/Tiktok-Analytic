import test from 'node:test';
import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';
import {runCutoverRehearsal, freezeAndCheckpoint, rollbackFixture, assertFixtureParity} from '../src/multiplatform/cutover';
import {TikTokWriter} from '../src/multiplatform/tiktokWriter';

test('isolated fixture cutover writes and rollback replay twice preserve all compatible fields',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query);
  assert.equal(r.status,'passed'); assert.equal(r.replayPasses,2); assert.equal(r.mappedRows,4);
  assert.equal((await f.query('SELECT count(*)::int AS n FROM channels WHERE username=$1',['fixture'])).rows[0].n,1);
  const a=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0];
  await f.query(`INSERT INTO channel_sync_state(username,lease_expires_at) VALUES($1,now()+interval '1 minute') ON CONFLICT(username) DO UPDATE SET lease_expires_at=excluded.lease_expires_at`,[a.current_handle]);
  await assert.rejects(freezeAndCheckpoint(f.query,r.workspaceId,r.accountId,a.current_handle),/Lease still active/);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership WHERE account_id=$1',[r.accountId])).rows[0].writer,'paused');
 } finally {await f.pg.close();}
});

test('rollback replays latest daily profiles across runs and refreshes already mapped video metadata',async()=>{
 const f=await createFixture();
 try {
  const r=await runCutoverRehearsal(f.query);
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2',checkpoint='{"cursor":"old-cursor"}' WHERE account_id=$1`,[r.accountId]);
  const policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  const writer=new TikTokWriter(f.query);
  const c=await writer.acquire({workspaceId:r.workspaceId,accountId:r.accountId,provider:'fixture',accessBasis:'synthetic',policyVersion:policy});
  const account=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0];
  await writer.saveProfile(c,{username:account.current_handle,displayName:'Latest',avatarUrl:'',isVerified:false,followers:99,likes:100,videoCount:1});
  const old=(await f.query('SELECT external_publication_id FROM analytics_v2.publications WHERE account_id=$1',[r.accountId])).rows[0];
  await writer.commitPage(c,{videos:[{videoId:old.external_publication_id,caption:'Updated title',coverUrl:'',duration:6,postedAt:new Date('2026-12-01'),views:90,likes:9,comments:2,shares:1,favorites:0}],nextCursor:null},'refresh');
  await writer.finish(c,'success');
  await rollbackFixture(f.query,r.workspaceId,r.accountId,r.sourceInstance);
  await rollbackFixture(f.query,r.workspaceId,r.accountId,r.sourceInstance);
  await assertFixtureParity(f.query,r.workspaceId,r.accountId,r.sourceInstance);
  assert.equal((await f.query('SELECT followers FROM channel_daily_stats d JOIN channels c ON c.id=d.channel_id WHERE c.username=$1',[account.current_handle])).rows[0].followers,99);
  assert.equal((await f.query('SELECT count(*)::int n FROM analytics_v2.account_observations WHERE account_id=$1',[r.accountId])).rows[0].n,2);
  assert.equal((await f.query('SELECT caption,duration FROM videos WHERE video_id=$1',[old.external_publication_id])).rows[0].caption,'Updated title');
  assert.equal((await f.query('SELECT older_cursor FROM channel_sync_state WHERE username=$1',[account.current_handle])).rows[0].older_cursor,null);
 } finally {await f.pg.close();}
});
