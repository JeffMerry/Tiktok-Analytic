import test from 'node:test';
import assert from 'node:assert/strict';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {SyncStore} from '../src/services/syncStore';
import {createLegacyFence} from '../src/multiplatform/legacyFence';
import type {Database} from '../src/config/db';

test('staged legacy rejects new work while paused, drains existing work and is fenced after v2 cutover',async()=>{
 const f=await createFixture();
 try {
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  const a=(await f.query(`SELECT * FROM analytics_v2.platform_accounts WHERE current_handle='fixture'`)).rows[0];
  await f.query(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy')`,[a.workspace_id,a.id]);
  const database:Database={query:f.query,transaction:async work=>{await f.query('BEGIN');try{const result=await work(f.query);await f.query('COMMIT');return result;}catch(e){await f.query('ROLLBACK');throw e;}}};
  const store=new SyncStore(database,createLegacyFence(a.workspace_id));
  const run=await store.acquire('fixture','manual','latest'); assert.ok(run);
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE account_id=$1`,[a.id]);
  await assert.rejects(store.acquire('fixture','manual','latest'));
  await assert.rejects(store.requestStarted('fixture',run.id));
  await f.query(`UPDATE analytics_v2.writer_ownership SET checkpoint='{"phase":"draining_legacy"}' WHERE account_id=$1`,[a.id]);
  await store.requestStarted('fixture',run.id);
  await store.finish('fixture',run.id);
  await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2' WHERE account_id=$1`,[a.id]);
  await assert.rejects(store.acquire('fixture','manual','latest'));
  await assert.rejects(store.saveProfile('fixture',run.id,{username:'fixture',displayName:'Forbidden',avatarUrl:'',isVerified:false,followers:1,likes:1,videoCount:1}));
  assert.equal((await f.query(`SELECT display_name FROM channels WHERE username='fixture'`)).rows[0].display_name,'Fixture');
 } finally {await f.pg.close();}
});
