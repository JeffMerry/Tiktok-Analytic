import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateMigrationApproval} from '../src/ops/migrationApproval';
const now=new Date('2026-12-16T10:00:00.000Z');
const expected={databaseUrl:'postgresql://operator:unit@db.example.com:5432/analytics',releaseSha:'a'.repeat(40),backupSha256:'b'.repeat(64)};
function approval(){return {schemaVersion:1,status:'operator-approved',environment:'production',operation:'schema-only-migration',reviewer:'Unit test',approvedAt:'2026-12-16T09:55:00.000Z',expiresAt:'2026-12-16T10:05:00.000Z',releaseSha:expected.releaseSha,backupSha256:expected.backupSha256,target:{host:'db.example.com',port:5432,database:'analytics',instanceIdentity:'7580000000000000000'},migrations:[{version:'20261213000000_fixture.sql',checksum:'c'.repeat(64)}],newEmptyTables:['analytics_v2.unit']};}
test('migration authority binds release, backup, target and expiry independently of v2 enablement',()=>{
 const input=approval();assert.deepEqual(validateMigrationApproval(input,expected,now),input);
 for(const changes of [{status:'pending'},{operation:'enable-v2'},{releaseSha:'d'.repeat(40)},{backupSha256:'d'.repeat(64)},{expiresAt:now.toISOString()},{approvedAt:'2026-12-16T10:01:00.000Z'},{target:{...input.target,host:'other.example.com'}},{target:{...input.target,database:'other'}},{target:{...input.target,instanceIdentity:''}},{migrations:[]},{newEmptyTables:[42]}])assert.throws(()=>validateMigrationApproval({...input,...changes},expected,now));
 assert.throws(()=>validateMigrationApproval(input,expected,new Date(NaN)));
 assert.throws(()=>validateMigrationApproval(input,{...expected,databaseUrl:'postgresql://unit@localhost/analytics'},now));
});

test('production migration CLI refuses an unapproved invocation before connecting',()=>{
 const {spawnSync}=require('node:child_process');
 const path=require('node:path');
 const result=spawnSync(process.execPath,[path.resolve(__dirname,'../node_modules/tsx/dist/cli.mjs'),path.resolve(__dirname,'../src/staging.ts'),'production-migrate'],{encoding:'utf8',env:{...process.env,ALLOW_PRODUCTION_MIGRATION:'0',DATABASE_URL:'postgresql://unit@127.0.0.1:1/never_connect',SYNC_SCHEDULER_MODE:'off'},timeout:15000,windowsHide:true});
 assert.equal(result.status,1);assert.match(result.stderr,/PRODUCTION_MIGRATION_APPROVAL_REQUIRED/);assert.doesNotMatch(result.stderr,/ECONNREFUSED/);
});
