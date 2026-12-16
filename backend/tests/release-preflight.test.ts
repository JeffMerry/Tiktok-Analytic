import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {assessOfflineRelease} from '../src/ops/releasePreflight';
const codes=['POLICY_NOT_APPROVED','TARGET_NOT_APPROVED','READER_NOT_READY','RELEASE_NOT_READY','MONITORING_NOT_READY','ROLLBACK_NOT_READY'];
test('offline preflight reports every absent production gate without trusting submitted approvals',()=>{
 for(const input of [undefined,null,{},[],{ready:true,policyApproved:true,productionTargetApproved:true,readerReady:true,artifactAndMigrationsReady:true,monitoringAndQuotaReady:true,rollbackCompatible:true}]){
  const report=assessOfflineRelease(input);
  assert.equal(report.scope,'offline-production-v2');assert.equal(report.ready,false);assert.deepEqual(report.blockedBy,codes);
  assert.equal(report.productionConnectionAttempted,false);
 }
});
test('v2 CLI has no dependency on production environment or database connectivity',()=>{
 const env={...process.env,DATABASE_URL:'postgresql://secret:do-not-print@127.0.0.1:1/no-connect',RAPIDAPI_KEY:'do-not-print-key'};
 const result=spawnSync(process.execPath,['--import','tsx','src/productionPreflight.ts','--v2-release'],{cwd:resolve(__dirname,'..'),env,encoding:'utf8',timeout:10000});
 assert.equal(result.status,1);const report=JSON.parse(result.stdout.trim());assert.deepEqual(report.blockedBy,codes);
 assert.equal(result.stdout.includes('secret'),false);assert.equal(result.stderr.includes('secret'),false);
 assert.equal(report.productionConnectionAttempted,false);
});
