import { randomUUID } from 'crypto';
import type { AddressInfo } from 'net';
import type { VerifiedStage } from '../multiplatform/stagingContext';
import { openVerifiedStage } from '../multiplatform/stagingContext';
import { completeStagedCutover, rollbackStagedRuntime } from '../multiplatform/runtimeCutover';
import { legacyFingerprints } from '../multiplatform/verifyTikTok';
import { createDataRuntime } from './dataRuntime';
import { readSecurityConfig } from '../services/security';
import type { TikTokProvider } from '../services/syncTypes';
function check(value:unknown,message:string):asserts value {if(!value)throw new Error(message);}
/** Verified local stage only. Fake provider, loopback HTTP, no upstream transport. */
export async function runServingRehearsal(control:VerifiedStage,root:string) {
 const a=(await control.query(`SELECT a.id,a.workspace_id,a.current_handle,a.policy_version,m.source_instance,m.legacy_id FROM analytics_v2.platform_accounts a JOIN analytics_v2.legacy_mappings m ON m.workspace_id=a.workspace_id AND m.target_id=a.id AND m.entity='channels' WHERE a.platform='tiktok' ORDER BY a.id`)).rows;
 check(a.length===1,'Exactly one imported TikTok account required');const account=a[0];
 const source=(await control.query(`SELECT d.* FROM public.channel_daily_stats d WHERE channel_id=$1 ORDER BY record_date DESC,fetched_at DESC,id DESC LIMIT 1`,[account.legacy_id])).rows[0];
 check(source,'Measured profile required');
 const suffix=randomUUID().replaceAll('-',''),policyId=randomUUID(),videoId=`serving_fixture_${suffix}`;
 await control.query(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference) VALUES($1,'tiktok_rapidapi','synthetic',$2,'["sync","verify"]',30,now()-interval '1 minute',now(),'Synthetic local serving rehearsal; no provider API')`,[policyId,suffix]);
 const options={workspaceId:account.workspace_id,accountId:account.id,sourceInstance:account.source_instance,importPolicyVersion:account.policy_version,providerId:'tiktok_rapidapi'};
 check((await completeStagedCutover(control.query,options)).status==='v2','Cutover failed');
 const before=await legacyFingerprints(control.query);let requests=0;
 const provider:TikTokProvider={profile:async()=>{requests++;return {username:account.current_handle,displayName:'Synthetic serving rehearsal',avatarUrl:'',isVerified:false,followers:Number(source.followers)+1,likes:Number(source.total_likes)+1,videoCount:Number(source.video_count)+1};},posts:async()=>{requests++;return {videos:[{videoId,caption:'Synthetic direct reader publication',coverUrl:'',duration:12,postedAt:new Date(),views:123,likes:10,comments:2,shares:1,favorites:0}],nextCursor:null};}};
 const env:NodeJS.ProcessEnv={...process.env,SYNC_WRITER_MODE:'staging-v2',DATA_READER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_REQUEST_DELAY_MS:'0',SYNC_WORKSPACE_ID:account.workspace_id,SYNC_ACCOUNT_ID:account.id,SYNC_PROVIDER_ID:'tiktok_rapidapi',SYNC_POLICY_VERSION:policyId,SYNC_ACCESS_BASIS:'synthetic'};
 const runtime=await createDataRuntime({env,provider,openStage:()=>openVerifiedStage(root)});
 let server: ReturnType<import('express').Express['listen']>|undefined;
 try {
  const {createApplication}=await import('../app');const token=randomUUID()+randomUUID();
  const app=createApplication(runtime,readSecurityConfig({SYNC_API_TOKEN:token,SYNC_RATE_LIMIT_PER_HOUR:'60'}));
  server=app.listen(0,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server!.once('listening',resolve);server!.once('error',reject);});
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request=async(path:string)=>{const response=await fetch(origin+path,{headers:{Authorization:`Bearer ${token}`,'X-Workspace-Id':account.workspace_id}});return {status:response.status,body:await response.json() as any};};
  const prefix='/api/v2/analytics',username=encodeURIComponent(account.current_handle);
  const initial=await request(`${prefix}/videos/${username}?limit=100`);check(initial.status===200,'Initial HTTP reader failed');
  const sync=await runtime.sync.run(account.current_handle,'manual','latest');check(sync.run?.status==='succeeded','Synthetic writer failed');
  check(JSON.stringify(before)===JSON.stringify(await legacyFingerprints(control.query)),'V2 sync mutated legacy business data');
  const stored=(await control.query(`SELECT id FROM analytics_v2.publications WHERE workspace_id=$1 AND account_id=$2 AND external_publication_id=$3`,[account.workspace_id,account.id,videoId])).rows[0];check(stored,'New publication missing');
  check((await control.query(`SELECT 1 FROM analytics_v2.legacy_mappings WHERE target_id=$1`,[stored.id])).rows.length===0,'New publication unexpectedly mapped before rollback');
  const visible=await request(`${prefix}/videos/${username}?limit=100&search=Synthetic%20direct`);check(visible.status===200,'Post-sync HTTP reader failed');
  const rows=Array.isArray(visible.body.data)?visible.body.data:visible.body.data?.data;check(Array.isArray(rows)&&rows.some((v:any)=>v.id===stored.id&&v.video_id===videoId&&v.views_count===123),'New unmapped publication not served immediately');
  const statuses:Record<string,number>={};for(const endpoint of ['overview','channel','growth','calendar','best-time','trends']){const result=await request(`${prefix}/${endpoint}/${username}?days=7&year=2026&month=12`);statuses[endpoint]=result.status;check(result.status===200,`HTTP ${endpoint} failed`);}
  check((await request(`/api/analytics/videos/${username}`)).status===409,'Old DTO endpoint must require v2 path');
  const rollback=await rollbackStagedRuntime(control.query,options);check(rollback.status==='legacy','Rollback failed');
  check((await control.query(`SELECT 1 FROM public.videos WHERE video_id=$1`,[videoId])).rows.length===1,'Rollback omitted new publication');
  const stale=await request(`${prefix}/videos/${username}`);check(stale.status!==200,'Stale v2 HTTP reader survived owner rollback');
  return {status:'passed',verifiedAt:new Date().toISOString(),database:control.identity.database,backupSha256:control.identity.backupSha256,fixtureOnly:true,sharedRuntime:true,http:true,readerVersion:2,immediateUnmappedPublication:true,uuidPreserved:true,legacyUnchangedBeforeRollback:true,rollbackReplayedNewPublication:true,staleReaderBlocked:true,staleReaderStatus:stale.status,endpoints:statuses,syntheticProviderRequests:requests,upstreamRequests:0,productionDatabaseWrites:0};
 } finally {if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));await runtime.close();}
}
