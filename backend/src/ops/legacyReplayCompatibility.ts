import type {DatabaseQuery} from '../config/db';
import {eligibleSQL} from './retentionWorker';
export interface LegacyReplayDataset {
 account:Record<string,any>|null;publications:Record<string,any>[];profiles:Record<string,any>[];
 observations:Record<string,any>[];runs:Record<string,any>[];state:Record<string,any>|null;identityConflict?:boolean;
}
function integer(value:unknown):bigint|null {
 if(typeof value==='bigint')return value;
 if(typeof value==='number')return Number.isSafeInteger(value)?BigInt(value):null;
 return typeof value==='string'&&/^-?\d+$/.test(value)?BigInt(value):null;
}
/** Pure representability verdict, never truncates, rounds or fills missing evidence. */
export function checkLegacyReplayCompatibility(data:LegacyReplayDataset,now=new Date()){
 const blocked=new Set<string>();const deny=(code:string)=>blocked.add(code);
 if(!data?.account||!Number.isFinite(now.getTime()))return {ready:false,blockedBy:['REPLAY_SCOPE_INVALID']};
 const bounded=(value:unknown,required=false)=>{
  if(value==null){if(required)deny('LEGACY_REQUIRED_VALUE_UNKNOWN');return;}
  const n=integer(value);if(n===null||n<0n||n>2147483647n)deny('LEGACY_INT_RANGE');
 };
 const text=(value:unknown,max:number,required=false)=>{if(value==null){if(required)deny('LEGACY_IDENTITY_UNKNOWN');return;}if(typeof value!=='string'||[...value].length>max||required&&!value.length)deny('LEGACY_TEXT_LENGTH');};
 const eligible=(row:Record<string,any>,expiry:string)=>{
  if(row.eligible===false||row[expiry]!=null&&(!Number.isFinite(new Date(row[expiry]).getTime())||new Date(row[expiry]).getTime()<=now.getTime()))deny('LEGACY_DATA_EXPIRED_OR_UNAUTHORIZED');
 };
 text(data.account.current_handle,100,true);text(data.account.display_name,255);eligible(data.account,'metadata_expires_at');
 if(!data.profiles.length)deny('LEGACY_REQUIRED_VALUE_UNKNOWN');
 const ids=new Set<string>();for(const p of data.publications){
  text(p.external_publication_id,100,true);if(ids.has(p.external_publication_id))deny('LEGACY_IDENTITY_AMBIGUOUS');ids.add(p.external_publication_id);
  if(p.duration_ms!=null){const n=integer(p.duration_ms);if(n===null||n<0n||n%1000n!==0n)deny('LEGACY_DURATION_LOSS');else bounded(n/1000n);}
  eligible(p,'metadata_expires_at');
 }
 for(const p of data.profiles){
  for(const key of ['audience_count','likes_count','publications_count'])bounded(p[key],true);
  if(p.record_date==null)deny('LEGACY_PROFILE_DATE_UNKNOWN');eligible(p,'expires_at');
 }
 for(const p of data.observations){for(const key of ['views_count','likes_count','comments_count','shares_count','saves_count'])bounded(p[key]);eligible(p,'expires_at');}
 for(const row of [...data.profiles,...data.observations])if(row.run_mode!=='legacy_import'&&Object.values(row.metric_status??{}).some(v=>v==='rounded'))deny('LEGACY_METRIC_QUALITY_LOSS');
 const runs=data.runs.filter(r=>r.mode!=='legacy_import');
 for(const r of runs){
  if(r.status==='running')deny('LEGACY_ACTIVE_RUN');
  if(r.pages_processed==null||r.videos_processed==null||typeof r.profile_saved!=='boolean'||typeof r.sweep_completed!=='boolean')deny('LEGACY_REPLAY_PROGRESS_UNKNOWN');
  bounded(r.pages_processed);bounded(r.videos_processed);bounded(r.request_count,true);eligible(r,'audit_expires_at');
 }
 if(runs.length&&(!data.state?.cursor||!Object.hasOwn(data.state.cursor,'older_cursor')))deny('LEGACY_CURSOR_UNKNOWN');
 if(data.state?.cursor?.older_cursor!=null&&typeof data.state.cursor.older_cursor!=='string')deny('LEGACY_CURSOR_UNKNOWN');
 if(data.identityConflict)deny('LEGACY_IDENTITY_AMBIGUOUS');
 return {ready:blocked.size===0,blockedBy:[...blocked]};
}
export async function loadLegacyReplayDataset(query:DatabaseQuery,scope:{workspaceId:string;accountId:string;sourceInstance:string;providerId?:string;requiredOperation?:'verify'},now=new Date()):Promise<LegacyReplayDataset>{
 const params=[scope.workspaceId,scope.accountId,now];
 const rows=async(table:string,metadata=false)=>{
  const alias='o',expiry=metadata?'metadata_expires_at':'expires_at',fetched=metadata?'metadata_fetched_at':'fetched_at';
  const operation=scope.requiredOperation?"p.allowed_operations ? 'verify'":"(p.allowed_operations ? 'verify' OR p.allowed_operations ? 'sync')";
  return (await query(`SELECT o.*,COALESCE(${eligibleSQL(alias,'p',expiry,fetched,'$3')} AND ${operation} AND p.effective_at<=$3,false) AS eligible FROM analytics_v2.${table} o LEFT JOIN analytics_v2.source_policy_versions p ON p.id=o.policy_version AND p.provider=o.source_provider AND p.access_basis=o.access_basis WHERE o.workspace_id=$1 AND o.${table==='platform_accounts'?'id':'account_id'}=$2`,params)).rows;
 };
 const account=(await rows('platform_accounts',true))[0]??null;
 const publications=await rows('publications',true),profiles=await rows('account_observations'),observations=await rows('publication_observations');
 const runs=(await query('SELECT * FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2',[scope.workspaceId,scope.accountId])).rows;
 const state=(await query(`SELECT * FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2${scope.providerId?' AND provider=$3':''}`,scope.providerId?[scope.workspaceId,scope.accountId,scope.providerId]:[scope.workspaceId,scope.accountId])).rows;
 const conflicts=(await query(`SELECT p.id FROM analytics_v2.publications p JOIN public.videos v ON v.video_id=p.external_publication_id
  WHERE p.workspace_id=$1 AND p.account_id=$2 AND NOT EXISTS(SELECT 1 FROM analytics_v2.legacy_mappings c WHERE c.workspace_id=$1 AND c.source_instance=$3 AND c.entity='channels' AND c.target_id=$2 AND c.legacy_id=v.channel_id::text) LIMIT 1`,[scope.workspaceId,scope.accountId,scope.sourceInstance])).rows.length;
 return {account,publications,profiles,observations,runs,state:state.length===1?state[0]:null,identityConflict:conflicts>0||state.length>1};
}
export async function assessLegacyReplay(query:DatabaseQuery,scope:Parameters<typeof loadLegacyReplayDataset>[1],now=new Date()){
 return checkLegacyReplayCompatibility(await loadLegacyReplayDataset(query,scope,now),now);
}
