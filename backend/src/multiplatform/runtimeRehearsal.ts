import {randomUUID} from 'crypto';
import type {Database,DatabaseQuery} from '../config/db';
import {SyncStore} from '../services/syncStore';
import {readSyncConfig} from '../services/syncConfig';
import type {TikTokProvider,VideoSnapshot} from '../services/syncTypes';
import type {VerifiedStage} from './stagingContext';
import {createLegacyFence} from './legacyFence';
import {createSyncRuntime} from './runtimeFactory';
import {onStage} from './v2SyncStore';
import {completeStagedCutover,rollbackStagedRuntime} from './runtimeCutover';
import {assertRuntimeOverviewParity} from './cutover';
import {verifyLegacyTikTok} from './verifyTikTok';

function check(value:unknown,message:string):asserts value {if(!value) throw new Error(message);}
function gate() {
 let enter!:()=>void,release!:()=>void;
 const entered=new Promise<void>(r=>{enter=r;}); const pending=new Promise<void>(r=>{release=r;});
 return {entered,release,wait:async()=>{enter();await pending;}};
}
/** Both arguments are independently verified connections to the same local stage. Uses no upstream service. */
export async function runRuntimeCutoverRehearsal(control:DatabaseQuery,workerStage:VerifiedStage) {
 const roots=(await control(`SELECT a.id,a.workspace_id,a.current_handle,m.source_instance,m.legacy_id,a.policy_version
   FROM analytics_v2.platform_accounts a JOIN analytics_v2.legacy_mappings m ON m.workspace_id=a.workspace_id AND m.target_id=a.id AND m.entity='channels'
   WHERE a.platform='tiktok' ORDER BY a.id`)).rows;
 check(roots.length===1,'Use a separate stage with exactly one imported account');
 const a=roots[0];
 check((await verifyLegacyTikTok(control,a.source_instance)).passed,'Initial migration parity must pass before runtime rehearsal');
 const legacy=(await control(`SELECT c.username,d.followers,d.total_likes,d.video_count FROM public.channels c
   JOIN LATERAL(SELECT * FROM public.channel_daily_stats WHERE channel_id=c.id ORDER BY record_date DESC LIMIT 1)d ON true WHERE c.id=$1`,[a.legacy_id])).rows[0];
 check(legacy,'A measured legacy profile is required');
 const old=(await control(`SELECT v.*,s.views,s.likes,s.comments,s.shares,s.favorites FROM public.videos v
   JOIN LATERAL(SELECT * FROM public.video_stats WHERE video_id=v.id ORDER BY fetched_at DESC,id DESC LIMIT 1)s ON true
   WHERE v.channel_id=$1 AND v.posted_at IS NOT NULL AND v.duration IS NOT NULL ORDER BY v.id LIMIT 1`,[a.legacy_id])).rows[0];
 check(old,'A measured publication is required');
 const suffix=randomUUID().replaceAll('-',''); const policyVersion=randomUUID(); const providerId='runtime_fixture';
 await control(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference)
   VALUES($1,$2,'synthetic',$3,'["sync"]',30,now(),now(),'Local runtime fixture only; no upstream API')`,[policyVersion,providerId,suffix]);
 const options={workspaceId:a.workspace_id,accountId:a.id,sourceInstance:a.source_instance,importPolicyVersion:a.policy_version,providerId};
 const config=readSyncConfig({SYNC_SCHEDULER_MODE:'off',SYNC_REQUEST_DELAY_MS:'0'});
 const raw=workerStage.query;
 const database:Database={query:(sql,params)=>onStage(raw,()=>raw(sql,params)),transaction:work=>onStage(raw,async()=>{
  await raw('BEGIN'); try {const result=await work(raw);await raw('COMMIT');return result;} catch(e){await raw('ROLLBACK');throw e;}
 })};
 for(const table of ['channels','videos','channel_daily_stats','video_stats']) await control(`SELECT setval(pg_get_serial_sequence('public.${table}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${table}),0),1),EXISTS(SELECT 1 FROM public.${table}))`);
 await control(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy') ON CONFLICT DO NOTHING`,[a.workspace_id,a.id]);
 const legacyGate=gate(),v2Gate=gate(); let requests=0;
 const n=(value:unknown)=>value==null?0:Number(value);
 const existing:VideoSnapshot={videoId:old.video_id,caption:'Legacy runtime tail',coverUrl:old.cover_url??'',duration:n(old.duration),postedAt:new Date(old.posted_at),views:n(old.views)+10,likes:n(old.likes)+1,comments:n(old.comments),shares:n(old.shares),favorites:n(old.favorites)};
 const newVideo={...existing,videoId:'runtime_tail_'+suffix,caption:'New legacy tail',postedAt:new Date(),views:10,likes:1,comments:0,shares:0,favorites:0};
 const profile=(step:number)=>({username:a.current_handle,displayName:'Staging runtime '+step,avatarUrl:'',isVerified:false,followers:n(legacy.followers)+step,likes:n(legacy.total_likes)+step,videoCount:n(legacy.video_count)+step});
 const legacyProvider:TikTokProvider={profile:async()=>{requests++;await legacyGate.wait();return profile(1);},posts:async()=>{requests++;return {videos:[existing,newVideo],nextCursor:null};}};
 const oldRuntime=createSyncRuntime({mode:'staging-legacy',stage:workerStage,provider:legacyProvider,config,workspaceId:a.workspace_id});
 const legacyRun=oldRuntime.run(a.current_handle,'manual','latest');
 await legacyGate.entered;
 try {
  check((await completeStagedCutover(control,options)).status==='draining','Cutover must wait for leased legacy worker');
  let blocked=false;try{await oldRuntime.run(a.current_handle,'manual','latest');}catch{blocked=true;}check(blocked,'New legacy run admitted during freeze');
 } finally {legacyGate.release();}
 const legacyResult=await legacyRun;check(legacyResult.run?.status==='succeeded','Legacy runtime must finish while draining');
 const switched=await completeStagedCutover(control,options);
 check(switched.status==='v2' && switched.tail,'Cutover did not reconcile tail and open v2');
 check((await verifyLegacyTikTok(control,a.source_instance)).passed,'Tail migration parity failed');
 let legacyBlocked=false;try{await oldRuntime.run(a.current_handle,'manual','latest');}catch{legacyBlocked=true;}check(legacyBlocked,'Legacy admitted a run after v2 cutover');
 const v2Provider:TikTokProvider={profile:async()=>{requests++;await v2Gate.wait();return profile(2);},posts:async()=>{requests++;return {videos:[{...existing,caption:'V2 runtime metadata',duration:existing.duration+1,views:existing.views+20},{...newVideo,videoId:'runtime_v2_'+suffix,caption:'New v2 publication'}],nextCursor:null};}};
 const v2Runtime=createSyncRuntime({mode:'staging-v2',stage:workerStage,provider:v2Provider,config,workspaceId:a.workspace_id,providerId,policyVersion,accessBasis:'synthetic'});
 const v2Run=v2Runtime.run(a.current_handle,'manual','latest');await v2Gate.entered;
 try {
  check((await rollbackStagedRuntime(control,options)).status==='draining','Rollback must drain the current v2 worker');
  let blocked=false;try{await v2Runtime.run(a.current_handle,'manual','latest');}catch{blocked=true;}check(blocked,'New v2 run admitted during rollback freeze');
 } finally {v2Gate.release();}
 const v2Result=await v2Run;check(v2Result.run?.status==='succeeded','V2 runtime must finish while draining');
 check((await rollbackStagedRuntime(control,options)).status==='legacy','Rollback did not restore legacy ownership');
 await assertRuntimeOverviewParity(control,a.id,a.current_handle);
 const counts=async()=>(await control(`SELECT (SELECT count(*) FROM public.videos) AS videos,(SELECT count(*) FROM public.video_stats) AS stats,(SELECT count(*) FROM analytics_v2.legacy_mappings) AS mappings,(SELECT count(*) FROM public.sync_runs) AS runs`)).rows[0];
 const before=JSON.stringify(await counts());
 check((await rollbackStagedRuntime(control,options)).alreadyComplete,'Rollback replay should be idempotent');
 check(before===JSON.stringify(await counts()),'Repeated rollback duplicated data');
 // Prove admission is restored using the same fenced store, without manufacturing another measurement.
 const store=new SyncStore(database,createLegacyFence(a.workspace_id));const resumed=await store.acquire(a.current_handle,'manual','latest');
 check(resumed,'Legacy admission was not restored');await store.finish(a.current_handle,resumed.id);
 await assertRuntimeOverviewParity(control,a.id,a.current_handle);
 return {status:'passed' as const,workspaceId:a.workspace_id,accountId:a.id,sourceInstance:a.source_instance,
  legacyDrainVerified:true,v2DrainVerified:true,tail:switched.tail,replayIdempotent:true,legacyAdmissionRestored:true,
  overviewPeriods:[7,30,90],syntheticProviderRequests:requests,upstreamRequests:0,
  legacyRunId:legacyResult.run.id,v2RunId:v2Result.run.id,legacyProviderContractPreserved:true,productionDatabaseWrites:0};
}
