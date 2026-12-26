import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import type {DatabaseQuery} from '../src/config/db';
import {applyMigrations} from '../src/services/migrations';
import {productionPreflight} from '../src/productionPreflight';
import {validateProductionConfig} from '../src/services/productionConfig';
const env={DATABASE_URL:'postgresql://not-used',RAPIDAPI_KEY:'not-used',RAPIDAPI_HOST:'service.p.rapidapi.com',PUBLIC_API_URL:'https://api.company.com/api',ALLOWED_ORIGINS:'https://dashboard.company.com',SYNC_API_TOKEN:'admin-0123456789-abcdefghijklmnopqrstuvwxyz',SYNC_SCHEDULER_MODE:'off',TRUST_PROXY_HOPS:'1'};
async function createFixture(){
 const pg=new PGlite();
 const query=(async(sql:string,params?:unknown[])=>params?pg.query(sql,params):(await pg.exec(sql)).at(-1)??{rows:[]}) as DatabaseQuery;
 await applyMigrations(query);
 return {pg,query};
}
test('preflight keeps schema and checksum validation on an injected local database',async()=>{
 const f=await createFixture();try{
  assert.equal((await productionPreflight(env,f.query)).schedulerMode,'off');
  await f.query(`UPDATE app_schema_migrations SET checksum=$1 WHERE version=(SELECT min(version) FROM app_schema_migrations)`,['bad']);
  await assert.rejects(productionPreflight(env,f.query),/Production migration missing or changed/);
 }finally{await f.pg.close();}
});
test('the assistant key is optional, but never weak or the admin one',()=>{
 const key='reader-0123456789-abcdefghijklmnopqrstuvwxyz';
 assert.doesNotThrow(()=>validateProductionConfig({...env,MCP_READ_TOKEN:key}));
 for(const bad of ['short',env.SYNC_API_TOKEN])assert.throws(()=>validateProductionConfig({...env,MCP_READ_TOKEN:bad}),/MCP_READ_TOKEN/);
});
test('production configuration rejects a weak admin token before queries',async()=>{
 let calls=0;
 assert.throws(()=>validateProductionConfig({...env,SYNC_API_TOKEN:'short'}),/SYNC_API_TOKEN/);
 await assert.rejects(productionPreflight({...env,SYNC_API_TOKEN:'short'},async()=>{calls++;return {rows:[]};}),/SYNC_API_TOKEN/);
 assert.equal(calls,0);
});
