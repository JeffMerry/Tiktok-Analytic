import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProductionContext, type ProductionConnection, type ProductionContextConfig } from '../src/ops/productionContext';
const now = new Date('2026-12-16T00:00:00Z');
const binding = {workspaceId:'11111111-1111-4111-8111-111111111111',accountId:'22222222-2222-4222-8222-222222222222',providerId:'tiktok_rapidapi' as const,policyVersion:'33333333-3333-4333-8333-333333333333',accessBasis:'provider_subscription'};
function config(): ProductionContextConfig {
 const release = {sha:'a'.repeat(40),artifactSha256:'b'.repeat(64),migrations:[{version:'20261213000000_initial.sql',checksum:'c'.repeat(64)}]};
 return {binding:{...binding},now,release,approval:{status:'operator-approved',environment:'production',target:{host:'db.production.acme.com',port:5432,database:'postgres',instanceIdentity:'approved-instance-unique-id',tlsRequired:true},binding:{...binding},release:structuredClone(release),reviewer:'Operator',approvedAt:'2026-12-15T00:00:00Z',expiresAt:'2026-12-17T00:00:00Z'},policyEvidence:{...binding,status:'operator-approved',environment:'production',evidenceKind:'provider-subscription',providerName:'Provider',subscription:'subscription-id',reference:'operator-reviewed-reference',reviewer:'Operator',approvedAt:'2026-12-15T00:00:00Z',expiresAt:'2026-12-17T00:00:00Z',revoked:false,historicalStorage:true,derivedAnalytics:true,display:true,backup:true,disposal:true,quota:true,retentionDays:90,maxHistoryDays:90,appHistoryDays:90}};
}
function fake(c=config()) {
 const statements: string[]=[]; let closed=0;
 const account:any={id:binding.accountId,workspace_id:binding.workspaceId,platform:'tiktok',source_provider:binding.providerId,policy_version:binding.policyVersion,access_basis:binding.accessBasis};
 const policy:any={id:binding.policyVersion,provider:binding.providerId,access_basis:binding.accessBasis,allowed_operations:['sync','analytics'],effective_at:'2026-12-01T00:00:00Z',retention_days:90};
 const ledger:any[]=structuredClone(c.release.migrations);
 const connection:ProductionConnection={observed:{...c.approval.target,tlsAuthorized:true},close:async()=>{closed++;},query:async(sql,params)=>{ statements.push(sql); if(sql.includes('platform_accounts')) {assert.deepEqual(params,[binding.workspaceId,binding.accountId]); return {rows:[account]};} if(sql.includes('source_policy_versions')) return {rows:[policy]}; if(sql.includes('app_schema_migrations')) return {rows:ledger}; return {rows:[]}; }};
 return {connection,account,policy,ledger,statements,get closed(){return closed;}};
}
test('verified context holds read-only transaction, exposes no writer, closes once',async()=>{
 const c=config(), f=fake(c); const v=await verifyProductionContext(c,async()=>f.connection);
 assert.equal(v.kind,'production'); assert.equal(v.releaseSha,c.release.sha); assert.equal((v as any).query,undefined); assert.equal((v as any).transaction,undefined);
 assert.equal(f.statements[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 await v.readOnlyQuery('SELECT 1'); await assert.rejects(v.readOnlyQuery('UPDATE secrets SET x=1'),/PRODUCTION_QUERY_NOT_READ_ONLY/);
 await assert.rejects(v.readOnlyQuery('SELECT 1; COMMIT'),/PRODUCTION_QUERY_NOT_READ_ONLY/);
 await v.close(); await v.close(); assert.equal(f.closed,1); assert.equal(f.statements.at(-1),'ROLLBACK');
 await assert.rejects(v.readOnlyQuery('SELECT 1'),/PRODUCTION_CONTEXT_CLOSED/);
});
const invalid: [string,(c:any)=>void][] = [
 ['missing approval',c=>delete c.approval],['local host',c=>c.approval.target.host='localhost'],['private literal',c=>c.approval.target.host='127.0.0.1'],['unknown target',c=>delete c.approval.target.instanceIdentity],['staging host',c=>c.approval.target.host='db.staging.acme.com'],['staging DB',c=>c.approval.target.database='tiktok_stage_unit'],['TLS missing',c=>c.approval.target.tlsRequired=false],['binding mismatch',c=>c.approval.binding.accountId=binding.workspaceId],['provider',c=>c.binding.providerId='unknown'],['policy missing',c=>c.policyEvidence={}],['expired',c=>c.approval.expiresAt='2026-12-15T12:00:00Z'],['invalid date',c=>c.approval.approvedAt='2026-02-30T00:00:00Z'],['bad sha',c=>c.release.sha='a'],['changed sha',c=>c.release.sha='d'.repeat(40)],['bad checksum',c=>c.release.migrations[0].checksum='no'],['changed checksum',c=>c.release.migrations[0].checksum='d'.repeat(64)],['bad digest',c=>c.release.artifactSha256='d'.repeat(64)],['migration order',c=>c.release.migrations.reverse().push(c.release.migrations[0])],['reserved access',c=>c.binding.accessBasis='synthetic']
];
for(const [name, mutate] of invalid) test(`rejects ${name} before connecting`,async()=>{ const c=config();mutate(c);let calls=0;await assert.rejects(verifyProductionContext(c,async()=>{calls++;throw Error('secret');}),/^Error: PRODUCTION_/);assert.equal(calls,0);});
for(const field of ['host','port','database','instanceIdentity','tlsAuthorized']) test(`rejects observed ${field} mismatch and closes before query`,async()=>{const c=config(),f=fake(c);(f.connection.observed as any)[field]=field==='tlsAuthorized'?false:field==='port'?6543:'wrong';await assert.rejects(verifyProductionContext(c,async()=>f.connection),/PRODUCTION_OBSERVED_TARGET_MISMATCH/);assert.equal(f.closed,1);assert.deepEqual(f.statements,[]);});
for(const [name,mutate] of [
 ['foreign workspace',(f:ReturnType<typeof fake>)=>f.account.workspace_id=binding.accountId],['wrong platform',(f:ReturnType<typeof fake>)=>f.account.platform='youtube'],['wrong DB provider',(f:ReturnType<typeof fake>)=>f.account.source_provider='other'],['wrong DB policy',(f:ReturnType<typeof fake>)=>f.policy.id=binding.accountId],['missing operations',(f:ReturnType<typeof fake>)=>f.policy.allowed_operations=['display']],['future effective',(f:ReturnType<typeof fake>)=>f.policy.effective_at='2027-01-01'],['retention mismatch',(f:ReturnType<typeof fake>)=>f.policy.retention_days=1],['extra ledger',(f:ReturnType<typeof fake>)=>f.ledger.push({...f.ledger[0]})],['changed ledger',(f:ReturnType<typeof fake>)=>f.ledger[0].checksum='d'.repeat(64)]
] as const) test(`denies ${name} in read-only transaction`,async()=>{const c=config(),f=fake(c);mutate(f);await assert.rejects(verifyProductionContext(c,async()=>f.connection),/^Error: PRODUCTION_/);assert.equal(f.closed,1);assert.equal(f.statements.at(-1),'ROLLBACK');assert.ok(f.statements.every(s=>/^(SELECT|BEGIN|ROLLBACK)/.test(s)));});
test('malformed input and connector failure are sanitized',async()=>{for(const input of [null,[],{},'secret']) await assert.rejects(verifyProductionContext(input,async()=>{throw Error('postgres://secret');}),/^Error: PRODUCTION_/);await assert.rejects(verifyProductionContext(config(),async()=>{throw Error('postgres://secret');}),/^Error: PRODUCTION_VERIFICATION_FAILED$/);});

test('local PostgreSQL engine prevents writes hidden inside SELECT functions',async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const db=new PGlite();
 try {
  await db.exec(`CREATE TABLE protected_business(id integer); CREATE FUNCTION attempt_business_write() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN INSERT INTO protected_business VALUES(1); RETURN 1; END $$`);
  const c=config(),f=fake(c),fixtureQuery=f.connection.query;
  f.connection.query=async(sql,params)=>{
   if(sql.includes('platform_accounts') || sql.includes('source_policy_versions') || sql.includes('app_schema_migrations')) return fixtureQuery(sql,params);
   return await db.query(sql,params) as any;
  };
  const context=await verifyProductionContext(c,async()=>f.connection);
  await assert.rejects(context.readOnlyQuery('SELECT attempt_business_write()'),/^Error: PRODUCTION_READ_FAILED$/);
  await context.close();
  assert.equal((await db.query('SELECT * FROM protected_business')).rows.length,0);
 } finally {await db.close();}
});

test('serializes accepted reads before rollback and sanitizes close errors',async()=>{
 const c=config(),f=fake(c);const q=f.connection.query;let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 f.connection.query=async(sql,params)=>{if(sql==='SELECT 123') {await waiting;f.statements.push(sql);return {rows:[]};}return q(sql,params);};
 const context=await verifyProductionContext(c,async()=>f.connection);
 const read=context.readOnlyQuery('SELECT 123');const closing=context.close();
 assert.equal(f.closed,0);release();await Promise.all([read,closing]);
 assert.deepEqual(f.statements.slice(-2),['SELECT 123','ROLLBACK']);
 const broken=fake(c);broken.connection.close=async()=>{throw Error('postgres://private');};
 const second=await verifyProductionContext(c,async()=>broken.connection);
 await assert.rejects(second.close(),/^Error: PRODUCTION_CLOSE_FAILED$/);
});

test('approval expiry during connection closes before querying',async()=>{
 const c=config(),f=fake(c);let clock=now;
 c.now=()=>clock;
 await assert.rejects(verifyProductionContext(c,async()=>{clock=new Date('2026-12-17T00:00:00Z');return f.connection;}),/PRODUCTION_APPROVAL_EXPIRED/);
 assert.equal(f.closed,1);assert.deepEqual(f.statements,[]);
});
test('approval and policy expiry deny queued reads without preventing close',async()=>{
 const c=config(),f=fake(c);let clock=now;c.now=()=>clock;
 const v=await verifyProductionContext(c,async()=>f.connection);
 clock=new Date('2026-12-17T00:00:00Z');
 await assert.rejects(v.readOnlyQuery('SELECT 123'),/PRODUCTION_APPROVAL_EXPIRED/);
 assert.ok(!f.statements.includes('SELECT 123'));await v.close();assert.equal(f.closed,1);
});
test('does not return read data once policy expires during query or accept mutated deadlines',async()=>{
 const c=config(),f=fake(c);let clock=now;c.now=()=>clock;
 (c.policyEvidence as any).expiresAt='2026-12-16T01:00:00Z';
 const q=f.connection.query;
 f.connection.query=async(sql,params)=>{if(sql==='SELECT 999'){clock=new Date('2026-12-16T01:00:00Z');return {rows:[]};}return q(sql,params);};
 const v=await verifyProductionContext(c,async()=>f.connection);
 (c.policyEvidence as any).expiresAt='2027-01-01T00:00:00Z';c.approval.expiresAt='2027-01-01T00:00:00Z';
 await assert.rejects(v.readOnlyQuery('SELECT 999'),/PRODUCTION_APPROVAL_EXPIRED/);
 await v.close();assert.equal(f.closed,1);
});
