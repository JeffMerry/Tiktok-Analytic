import {test} from 'node:test';import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';import {runCutoverRehearsal} from '../src/multiplatform/cutover';
import {TikTokWriter} from '../src/multiplatform/tiktokWriter';import {readRunProgress} from '../src/ops/runProgress';
import {V2SyncStore} from '../src/multiplatform/v2SyncStore';
test('progress survives cursor pruning, duplicate pages and deletion of API observations',async()=>{
 const f=await createFixture();try{
  const a=await runCutoverRehearsal(f.query),policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2',provider='fixture' WHERE account_id=$1`,[a.accountId]);
  const writer=new TikTokWriter(f.query);let first='';
  for(let i=0;i<13;i++){
   const c=await writer.acquire({workspaceId:a.workspaceId,accountId:a.accountId,provider:'fixture',accessBasis:'synthetic',policyVersion:policy,source:'manual'});if(!i)first=c.runId;
   await writer.saveProfile(c,{username:'unused',displayName:'Unit',avatarUrl:'',isVerified:false,followers:1,likes:1,videoCount:0});
   await writer.commitPage(c,{videos:[],nextCursor:null},'page',{cursor:null,complete:true,cooldownHours:1});
   await writer.commitPage(c,{videos:[],nextCursor:null},'page',{cursor:null,complete:true,cooldownHours:1});
   await writer.finish(c,'failed','HTTP_429','secret-token=https://password@host');
  }
  const scope={workspaceId:a.workspaceId,accountId:a.accountId};
  const record=await readRunProgress(f.query,scope,first);assert.equal(record!.pages_processed,1);assert.equal(record!.sweep_completed,true);assert.equal(record!.profile_saved,true);assert.equal(record!.videos_processed,'0');assert.doesNotMatch(record!.error_message_safe,/secret|password/);
  const cursor=(await f.query('SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1',[a.accountId])).rows[0].cursor;assert.equal(cursor.run_pages[first],undefined);
  await f.query('DELETE FROM analytics_v2.account_observations WHERE ingestion_run_id=$1',[first]);assert.deepEqual(await readRunProgress(f.query,scope,first),record);
  assert.equal(await readRunProgress(f.query,{workspaceId:a.accountId,accountId:a.accountId},first),null);
 }finally{await f.pg.close();}
});

test('historical progress defaults to unknown, and durable status does not fabricate zero',async()=>{
 const f=await createFixture();try{
  const a=await runCutoverRehearsal(f.query),policy=(await f.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='fixture'`)).rows[0].id;
  const run=(await f.query(`INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis,status,started_at) VALUES($1,$2,'fixture','manual','sync',$3,'synthetic','failed','2040-01-01') RETURNING id`,[a.workspaceId,a.accountId,policy])).rows[0].id;
  const row=await readRunProgress(f.query,{workspaceId:a.workspaceId,accountId:a.accountId},run);assert.equal(row!.pages_processed,null);assert.equal(row!.sweep_completed,null);assert.equal(row!.videos_processed,null);
  const username=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[a.accountId])).rows[0].current_handle;
  const status=await new V2SyncStore(f.query,{workspaceId:a.workspaceId,accountId:a.accountId,providerId:'fixture',policyVersion:policy,accessBasis:'synthetic'}).status(username);
  assert.equal(status.history[0].pages_processed,null);assert.equal(status.history[0].sweep_completed,null);
 }finally{await f.pg.close();}
});
