import type {DatabaseQuery} from '../../src/config/db';
import type {ProductionConnection,ProductionContextConfig} from '../../src/ops/productionContext';
import {verifyProductionWriterContext,type ProductionWriterApproval} from '../../src/ops/productionWriterContext';
import {createFixture} from './multiplatformFixture';
import {runCutoverRehearsal} from '../../src/multiplatform/cutover';

/** Isolated PGlite + fabricated operator records. Never production evidence or a real connector. */
export async function productionRuntimeFixture() {
 const f=await createFixture();
 const r=await runCutoverRehearsal(f.query);
 const policy='30000000-0000-4000-8000-000000000001';
 await f.query(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference,retention_days,expires_at)
 VALUES($1,'tiktok_rapidapi','provider_subscription','unit-only','["sync","analytics"]','2026-01-01','2026-01-01','unit only: no provider rights',90,'2030-01-01T00:00:00Z')`,[policy]);
 await f.query(`UPDATE analytics_v2.platform_accounts SET source_provider='tiktok_rapidapi',policy_version=$2,access_basis='provider_subscription' WHERE id=$1`,[r.accountId,policy]);
 await f.query(`UPDATE analytics_v2.writer_ownership SET writer='v2',provider='tiktok_rapidapi',checkpoint=$2::jsonb WHERE account_id=$1`,[r.accountId,JSON.stringify({environment:'production',release_sha:'a'.repeat(40),phase:'v2'})]);
 const binding={workspaceId:r.workspaceId,accountId:r.accountId,providerId:'tiktok_rapidapi' as const,policyVersion:policy,accessBasis:'provider_subscription'};
 const migrations=(await f.query('SELECT version,checksum FROM public.app_schema_migrations ORDER BY version')).rows as {version:string;checksum:string}[];
 const release={sha:'a'.repeat(40),artifactSha256:'b'.repeat(64),migrations};
 let now=new Date('2026-12-17T00:00:00Z'),closed=0;
 const config:ProductionContextConfig={binding,release,now:()=>new Date(now),approval:{status:'operator-approved',environment:'production',reviewer:'Unit test only',approvedAt:'2026-12-16T00:00:00Z',expiresAt:'2030-01-01T00:00:00Z',target:{host:'db.production.acme.com',port:5432,database:'postgres',instanceIdentity:'unit-only-never-a-real-target',tlsRequired:true},binding,release},policyEvidence:{...binding,status:'operator-approved',environment:'production',evidenceKind:'provider-subscription',providerName:'Unit test only',subscription:'unit-only',reference:'not real evidence',reviewer:'Unit test only',approvedAt:'2026-12-16T00:00:00Z',expiresAt:'2030-01-01T00:00:00Z',revoked:false,historicalStorage:true,derivedAnalytics:true,display:true,backup:true,disposal:true,quota:true,retentionDays:90,maxHistoryDays:90,appHistoryDays:90}};
 const approval:ProductionWriterApproval={status:'operator-approved',environment:'production',operation:'tiktok-runtime-write',binding,instanceIdentity:config.approval.target.instanceIdentity,releaseSha:release.sha,providerRequests:'reserved-only',reviewer:'Unit test only',approvedAt:'2026-12-16T00:00:00Z',expiresAt:'2030-01-01T00:00:00Z'};
 const connection:ProductionConnection={query:f.query,observed:{...config.approval.target,tlsAuthorized:true},close:async()=>{closed++;}};
 const username=(await f.query('SELECT current_handle FROM analytics_v2.platform_accounts WHERE id=$1',[r.accountId])).rows[0].current_handle as string;
 return {...f,binding,config,approval,connection,username,setNow:(value:string)=>{now=new Date(value);},closed:()=>closed,
  context:()=>verifyProductionWriterContext(config,approval,async()=>connection)};
}
