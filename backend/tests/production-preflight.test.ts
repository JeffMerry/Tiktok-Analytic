import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createFixture} from './helpers/multiplatformFixture';
import {productionPreflight,offlineReleasePreflight} from '../src/productionPreflight';
import {validateProductionConfig} from '../src/services/productionConfig';
const env={DATABASE_URL:'postgresql://not-used',RAPIDAPI_KEY:'not-used',RAPIDAPI_HOST:'service.p.rapidapi.com',PUBLIC_API_URL:'https://api.company.com/api',ALLOWED_ORIGINS:'https://dashboard.company.com',SYNC_API_TOKEN:'admin-0123456789-abcdefghijklmnopqrstuvwxyz',SYNC_SCHEDULER_MODE:'off',TRUST_PROXY_HOPS:'1'};
test('legacy preflight keeps schema and checksum validation on an injected local database',async()=>{
 const f=await createFixture();try{
  assert.equal((await productionPreflight(env,f.query)).schedulerMode,'off');
  await f.query(`UPDATE app_schema_migrations SET checksum=$1 WHERE version=(SELECT min(version) FROM app_schema_migrations)`,['bad']);
  await assert.rejects(productionPreflight(env,f.query),/Production migration missing or changed/);
 }finally{await f.pg.close();}
});
test('production configuration rejects stage/unknown v2 modes before queries',async()=>{
 let calls=0;
 for(const override of [{SYNC_WRITER_MODE:'production-v2'},{SYNC_WRITER_MODE:'staging-v2'},{DATA_READER_MODE:'staging-legacy'},{STAGING_RUN_ID:'local-stage'},{STAGING_ROOT:'local-stage'}]){
  assert.throws(()=>validateProductionConfig({...env,...override}),/Invalid production/);
  await assert.rejects(productionPreflight({...env,...override},async()=>{calls++;return {rows:[]};}),/Invalid production/);
 }
 assert.equal(calls,0);
});
test('record parsing is bounded and cannot expose supplied credential strings',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'release-record-test-'));
 const file=path.join(root,'record.json');
 try{
  fs.writeFileSync(file,JSON.stringify({schemaVersion:1,ready:true,apiKey:'secret-never-print'}));
  const result=offlineReleasePreflight(['--record',file]);assert.equal(result.ready,false);assert.equal(JSON.stringify(result).includes('secret-never-print'),false);
  fs.writeFileSync(file,'x'.repeat(131073));assert.throws(()=>offlineReleasePreflight(['--record',file]),/INVALID_RELEASE_RECORD/);
  fs.writeFileSync(file,'invalid JSON');assert.throws(()=>offlineReleasePreflight(['--record',file]));
  assert.throws(()=>offlineReleasePreflight(['--unknown',file]));
 }finally{fs.unlinkSync(file);fs.rmdirSync(root);}
});
