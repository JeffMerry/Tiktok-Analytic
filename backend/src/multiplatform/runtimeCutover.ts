import type {DatabaseQuery} from '../config/db';
import {transaction} from './tiktokWriter';
import {reconcileLegacyTail} from './reconcileLegacyTail';
import {assertFixtureParity,assertRuntimeOverviewParity,replayStagedAccount} from './cutover';
import {publishStagedServing} from '../ops/stagedServingState';
import {assessLegacyReplay} from '../ops/legacyReplayCompatibility';

export type StagedCutoverOptions={workspaceId:string;accountId:string;sourceInstance:string;importPolicyVersion:string;providerId:string};
/** Explicit local operator step; does not open admission or create a production mode. */
export async function initializeStagedServing(q:DatabaseQuery,o:StagedCutoverOptions){
 return transaction(q,async()=>{
  const a=await scope(q,o);
  await q(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy') ON CONFLICT DO NOTHING`,[o.workspaceId,o.accountId]);
  const row=(await q('SELECT writer FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',[o.workspaceId,o.accountId])).rows[0];
  if(row.writer!=='legacy')throw Error('SERVING_INITIALIZATION_NOT_LEGACY');
  if((await q('SELECT username FROM public.channel_sync_state WHERE username=$1 AND active_run_id IS NOT NULL AND lease_expires_at>clock_timestamp() FOR UPDATE',[a.current_handle])).rows.length)throw Error('SERVING_WORKER_NOT_DRAINED');
  await assertFixtureParity(q,o.workspaceId,o.accountId,o.sourceInstance);
  await assertRuntimeOverviewParity(q,o.accountId,a.current_handle);
  if(!(await assessLegacyReplay(q,{...o,requiredOperation:'verify'})).ready)throw Error('SERVING_INITIALIZATION_BLOCKED');
  return publishStagedServing(q,o,'legacy');
 });
}
async function scope(q:DatabaseQuery,o:StagedCutoverOptions) {
 const row=(await q(`SELECT a.current_handle,m.legacy_id FROM analytics_v2.platform_accounts a
   JOIN analytics_v2.legacy_mappings m ON m.workspace_id=a.workspace_id AND m.target_id=a.id AND m.entity='channels'
   WHERE a.workspace_id=$1 AND a.id=$2 AND a.platform='tiktok' AND m.source_instance=$3`,[o.workspaceId,o.accountId,o.sourceInstance])).rows[0];
 if(!row) throw new Error('Staging account source mapping missing');
 return row;
}
/** Admission freeze commits separately, so active legacy workers may drain before a retry. */
export async function pauseStagedLegacy(q:DatabaseQuery,o:StagedCutoverOptions) {
 return transaction(q,async()=>{
  const a=await scope(q,o);
  await q(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy') ON CONFLICT DO NOTHING`,[o.workspaceId,o.accountId]);
  const row=(await q(`SELECT writer,checkpoint FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[o.workspaceId,o.accountId])).rows[0];
  if(row.writer==='v2') return {alreadyV2:true,drained:true};
  if(row.writer==='paused' && row.checkpoint.phase!=='draining_legacy') throw new Error('Another transition is in progress');
  await q(`UPDATE analytics_v2.writer_ownership SET writer='paused',checkpoint=checkpoint||$3::jsonb WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId,JSON.stringify({stage_only:true,source_instance:o.sourceInstance,phase:'draining_legacy',legacy_channel_id:a.legacy_id,legacy_username:a.current_handle})]);
  const lease=(await q(`SELECT active_run_id FROM public.channel_sync_state WHERE username=$1 AND active_run_id IS NOT NULL AND lease_expires_at>clock_timestamp() FOR UPDATE`,[a.current_handle])).rows.length;
  return {alreadyV2:false,drained:lease===0};
 });
}
/** Only used with an openVerifiedStage control connection; never called by the production runtime. */
export async function completeStagedCutover(q:DatabaseQuery,o:StagedCutoverOptions) {
 await q('SELECT pg_advisory_lock(hashtextextended($1,0))',['runtime-cutover:'+o.accountId]);
 try {
  const paused=await pauseStagedLegacy(q,o);
  if(paused.alreadyV2) return {status:'v2' as const,alreadyComplete:true};
  if(!paused.drained) return {status:'draining' as const,alreadyComplete:false};
  const a=await scope(q,o);
  const highWater:Record<string,unknown>={};
  for(const table of ['channels','videos','channel_daily_stats','video_stats']) highWater[table]=(await q(`SELECT COALESCE(max(id),0)::text AS id FROM public.${table}`)).rows[0].id;
  await q(`UPDATE analytics_v2.writer_ownership SET checkpoint=checkpoint||$3::jsonb WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId,JSON.stringify({high_water_ids:highWater})]);
  const tail=await reconcileLegacyTail(q,{workspaceId:o.workspaceId,accountId:o.accountId,sourceInstance:o.sourceInstance,policyVersionId:o.importPolicyVersion});
  await assertFixtureParity(q,o.workspaceId,o.accountId,o.sourceInstance);
  await assertRuntimeOverviewParity(q,o.accountId,a.current_handle);
  await transaction(q,async()=>{
   const owned=(await q(`SELECT writer,checkpoint FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[o.workspaceId,o.accountId])).rows[0];
   if(owned?.writer!=='paused'||owned.checkpoint.phase!=='draining_legacy') throw new Error('Cutover ownership changed');
   const legacy=(await q(`SELECT * FROM public.channel_sync_state WHERE username=$1 FOR UPDATE`,[a.current_handle])).rows[0];
   if(legacy?.active_run_id && new Date(legacy.lease_expires_at).getTime()>Date.now()) throw new Error('Legacy worker still active');
   await q(`INSERT INTO analytics_v2.account_sync_state(workspace_id,account_id,provider,cursor,last_success_at)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,account_id,provider) DO UPDATE SET cursor=EXCLUDED.cursor,last_success_at=EXCLUDED.last_success_at`,[o.workspaceId,o.accountId,o.providerId,JSON.stringify({older_cursor:legacy?.older_cursor??null,older_due_at:legacy?.older_due_at??new Date(0).toISOString(),last_sweep_completed_at:legacy?.last_sweep_completed_at??null,last_daily_sync_date:legacy?.last_daily_sync_date??null}),legacy?.last_successful_at??null]);
   await q(`UPDATE analytics_v2.writer_ownership SET writer='v2',provider=$3,lease_token=NULL,lease_expires_at=NULL,checkpoint=checkpoint||$4::jsonb WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId,o.providerId,JSON.stringify({phase:'v2',tail})]);
   if(owned.checkpoint.serving)await publishStagedServing(q,o,'v2');
  });
  return {status:'v2' as const,alreadyComplete:false,highWater,tail};
 } finally {await q('SELECT pg_advisory_unlock(hashtextextended($1,0))',['runtime-cutover:'+o.accountId]);}
}
export async function rollbackStagedRuntime(q:DatabaseQuery,o:StagedCutoverOptions) {
 await q('SELECT pg_advisory_lock(hashtextextended($1,0))',['runtime-cutover:'+o.accountId]);
 try {
  const paused=await transaction(q,async()=>{
   const row=(await q(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[o.workspaceId,o.accountId])).rows[0];
   if(!row || row.checkpoint.stage_only!==true || row.checkpoint.source_instance!==o.sourceInstance) throw new Error('Staging rollback scope missing');
   if(row.writer==='legacy') return {alreadyLegacy:true,drained:true};
   if(row.writer==='paused' && row.checkpoint.phase!=='draining_v2') throw new Error('Another transition is in progress');
   await q(`UPDATE analytics_v2.writer_ownership SET writer='paused',checkpoint=checkpoint||'{"phase":"draining_v2"}' WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId]);
   const active=(await q(`SELECT active_run_id FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND active_run_id IS NOT NULL AND lease_expires_at>clock_timestamp() FOR UPDATE`,[o.workspaceId,o.accountId])).rows.length;
   return {alreadyLegacy:false,drained:!active};
  });
  if(!paused.drained) return {status:'draining' as const,alreadyComplete:false};
  if(paused.alreadyLegacy) {
   const a=await scope(q,o); await assertFixtureParity(q,o.workspaceId,o.accountId,o.sourceInstance); await assertRuntimeOverviewParity(q,o.accountId,a.current_handle);
   return {status:'legacy' as const,alreadyComplete:true};
  }
  await transaction(q,async()=>{
   await q(`UPDATE analytics_v2.ingestion_runs SET status=CASE WHEN EXISTS(SELECT 1 FROM analytics_v2.account_observations a WHERE a.ingestion_run_id=ingestion_runs.id) OR EXISTS(SELECT 1 FROM analytics_v2.publication_observations p WHERE p.ingestion_run_id=ingestion_runs.id) THEN 'partial' ELSE 'failed' END,finished_at=clock_timestamp(),error_code='INTERRUPTED' WHERE workspace_id=$1 AND account_id=$2 AND status='running'`,[o.workspaceId,o.accountId]);
   await q(`UPDATE analytics_v2.account_sync_state SET active_run_id=NULL,lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId]);
   await q(`UPDATE analytics_v2.writer_ownership SET lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[o.workspaceId,o.accountId]);
  });
  await replayStagedAccount(q,o.workspaceId,o.accountId,o.sourceInstance);
  return {status:'legacy' as const,alreadyComplete:false};
 } finally {await q('SELECT pg_advisory_unlock(hashtextextended($1,0))',['runtime-cutover:'+o.accountId]);}
}
