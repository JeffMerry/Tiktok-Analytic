import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {ownedLiveDirectory} from '../src/multiplatform/liveSmokeRunner';

test('disposable cleanup rejects other runs, ownership mismatches and escaped data directories',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'live-cleanup-test-'));const run='live-tiktok-fixture';
 const directory=path.join(root,'.local','staging-runs',run);fs.mkdirSync(path.join(directory,'staging-postgres'),{recursive:true});
 const marker=path.join(directory,'live-smoke-owner.json');fs.writeFileSync(marker,JSON.stringify({runId:run,nonce:'owner'}));
 try {
  assert.equal(ownedLiveDirectory(root,run,'owner'),directory);
  assert.throws(()=>ownedLiveDirectory(root,'multiplatform-20261215','owner'));
  assert.throws(()=>ownedLiveDirectory(root,'../escape','owner'));
  assert.throws(()=>ownedLiveDirectory(root,run,'wrong-owner'));
  fs.writeFileSync(path.join(directory,'staging-postgres','state.json'),JSON.stringify({database:'tiktok_stage_fixture',password:'fake',port:55437,data:path.join(root,'original-data'),backupSha256:'a'.repeat(64)}));
  assert.throws(()=>ownedLiveDirectory(root,run,'owner'));
 } finally {assert.equal(path.dirname(root),os.tmpdir());fs.rmSync(root,{recursive:true,force:true});}
});
