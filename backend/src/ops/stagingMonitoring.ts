import type {DatabaseQuery} from '../config/db';
import type {ServingScope} from './stagedServingState';
import {selectStagedServing} from './stagedServingState';
import {eligibleSQL} from './retentionWorker';
import {safeRunCode} from './runProgress';

type Row = Record<string, any>;
type Level = 'info' | 'warning' | 'critical';
export interface MonitorBinding extends ServingScope {username:string;budgetId?:string}
const iso = (value:unknown):string|null => {
  if(value==null)return null;
  const date=new Date(value as string);
  return Number.isFinite(date.getTime())?date.toISOString():null;
};
/** Caller owns a read-only snapshot. No provider, rate-limit write, repair or admission side effect. */
export async function collectStagingMonitoring(query:DatabaseQuery,binding:MonitorBinding){
  await query("SET LOCAL statement_timeout='5s'");
  await query("SET LOCAL lock_timeout='1s'");
  const now=new Date((await query('SELECT CURRENT_TIMESTAMP AS checked_at')).rows[0].checked_at);
  if(!Number.isFinite(now.getTime()))throw Error('MONITOR_CLOCK_UNAVAILABLE');
  const at=now.getTime(),params=[binding.workspaceId,binding.accountId,now];
  const signals:{code:string;level:Level}[]=[];
  const signal=(code:string,level:Level)=>{if(!signals.some(s=>s.code===code))signals.push({code,level});};
  const age=(value:unknown)=>{
    const date=iso(value);if(date===null)return null;
    const seconds=(at-Date.parse(date))/1000;
    if(seconds<0){signal('CLOCK_OR_TIMESTAMP_INVALID','critical');return null;}
    return Math.floor(seconds);
  };
  const account=(await query(`SELECT current_handle FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2 AND platform='tiktok'`,params.slice(0,2))).rows[0];
  if(!account||account.current_handle!==binding.username)throw Error('MONITOR_BINDING_UNAVAILABLE');
  const owner=(await query(`SELECT writer,provider,lease_token,lease_expires_at,checkpoint FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2`,params.slice(0,2))).rows[0];
  let serving:{mode:'legacy'|'v2';readOnly:boolean}|null=null;
  try{const selected=await selectStagedServing(query,binding);serving={mode:selected.mode,readOnly:selected.readOnly};}
  catch{signal('SERVING_UNAVAILABLE','critical');}
  if(!owner)signal('OWNERSHIP_MISSING','critical');
  if(owner?.writer==='paused')signal('WRITER_PAUSED','info');
  const v2=(await query(`SELECT s.provider,s.active_run_id,s.lease_token,s.lease_expires_at,s.last_success_at,r.status AS run_status,r.started_at
    FROM analytics_v2.account_sync_state s LEFT JOIN analytics_v2.ingestion_runs r ON r.workspace_id=s.workspace_id AND r.account_id=s.account_id AND r.id=s.active_run_id
    WHERE s.workspace_id=$1 AND s.account_id=$2`,params.slice(0,2))).rows;
  const legacy=(await query(`SELECT active_run_id,lease_expires_at,last_successful_at FROM public.channel_sync_state WHERE username=$1`,[binding.username])).rows[0];
  const active=(row:Row|undefined)=>Boolean(row?.active_run_id&&iso(row.lease_expires_at)&&new Date(row.lease_expires_at).getTime()>at);
  const activeV2=v2.filter(active),legacyActive=active(legacy);
  if(activeV2.length>1||legacyActive&&activeV2.length)signal('DUAL_ACTIVE_LEASE','critical');
  for(const state of activeV2){
    const draining=owner?.writer==='paused'&&owner.checkpoint?.phase==='draining_v2';
    if((owner?.writer!=='v2'&&!draining)||owner?.provider!==state.provider||owner?.lease_token!==state.lease_token||!iso(owner?.lease_expires_at)||new Date(owner.lease_expires_at).getTime()<=at||state.run_status!=='running')signal('LEASE_OWNERSHIP_CONFLICT','critical');
  }
  if(legacyActive&&!(owner?.writer==='legacy'||owner?.writer==='paused'&&owner.checkpoint?.phase==='draining_legacy'))signal('LEASE_OWNERSHIP_CONFLICT','critical');
  const selectedState=v2.find(s=>s.provider==='tiktok_rapidapi');
  if(iso(owner?.lease_expires_at)&&new Date(owner.lease_expires_at).getTime()>at&&!activeV2.some(s=>s.lease_token===owner.lease_token))signal('OWNER_LEASE_WITHOUT_RUN','critical');
  if(owner?.writer==='v2'&&(!selectedState||owner.provider!=='tiktok_rapidapi'))signal('SYNC_STATE_MISSING','critical');
  if(owner?.writer==='legacy'&&owner.checkpoint?.serving?.readOnly===true&&legacyActive)signal('LEASE_OWNERSHIP_CONFLICT','critical');
  const runningV2=(await query(`SELECT r.started_at,r.id=s.active_run_id AS linked,s.lease_expires_at FROM analytics_v2.ingestion_runs r
    LEFT JOIN analytics_v2.account_sync_state s ON s.workspace_id=r.workspace_id AND s.account_id=r.account_id AND s.provider=r.provider
    WHERE r.workspace_id=$1 AND r.account_id=$2 AND r.mode<>'legacy_import' AND r.status='running'`,params.slice(0,2))).rows;
  const runningLegacy=(await query(`SELECT r.started_at,r.id=s.active_run_id AS linked,s.lease_expires_at FROM public.sync_runs r
    LEFT JOIN public.channel_sync_state s ON s.username=r.username WHERE r.username=$1 AND r.status='running'`,[binding.username])).rows;
  const running=[...runningV2,...runningLegacy];
  for(const run of running){
    const elapsed=age(run.started_at);
    if(elapsed===null)signal('RUN_TIMESTAMP_UNKNOWN','warning');
    if(elapsed!==null&&elapsed>=600)signal('RUN_LONG_RUNNING','warning');
    const expiry=iso(run.lease_expires_at);
    if(!run.linked||!expiry){signal('RUN_WITHOUT_LEASE','critical');continue;}
    if(at-Date.parse(expiry)>=60000)signal('RUN_LEASE_EXPIRED','warning');
  }
  const eligibility=(alias:string,expiry:string,fetched:string)=>`JOIN analytics_v2.source_policy_versions pol ON pol.id=${alias}.policy_version AND pol.provider=${alias}.source_provider AND pol.access_basis=${alias}.access_basis AND pol.allowed_operations ? 'verify' AND pol.effective_at<=$3
    WHERE ${alias}.workspace_id=$1 AND ${alias}.${alias==='a'?'id':'account_id'}=$2 AND ${alias}.source_provider='tiktok_rapidapi' AND ${eligibleSQL(alias,'pol',expiry,fetched,'$3')}`;
  const metadata=(await query(`SELECT a.id FROM analytics_v2.platform_accounts a ${eligibility('a','metadata_expires_at','metadata_fetched_at')}`,params)).rows.length===1;
  const profile=(await query(`SELECT max(o.fetched_at) AS latest FROM analytics_v2.account_observations o ${eligibility('o','expires_at','fetched_at')} AND o.audience_kind='followers'`,params)).rows[0]?.latest;
  const publication=(await query(`SELECT max(o.fetched_at) AS latest FROM analytics_v2.publication_observations o ${eligibility('o','expires_at','fetched_at')}
    AND EXISTS(SELECT 1 FROM analytics_v2.publications p JOIN analytics_v2.source_policy_versions pp ON pp.id=p.policy_version AND pp.provider=p.source_provider AND pp.access_basis=p.access_basis AND pp.allowed_operations ? 'verify' AND pp.effective_at<=$3
      WHERE p.workspace_id=o.workspace_id AND p.account_id=o.account_id AND p.id=o.publication_id AND p.platform='tiktok' AND p.source_provider='tiktok_rapidapi' AND ${eligibleSQL('p','pp','metadata_expires_at','metadata_fetched_at','$3')})`,params)).rows[0]?.latest;
  const profileAge=metadata?age(profile):null,publicationAge=metadata?age(publication):null;
  if(!metadata){signal('SERVING_DATA_UNAVAILABLE','critical');serving=null;}
  if(!metadata||!profile)signal('NO_ELIGIBLE_PROFILE','warning');
  if(!publication)signal('NO_ELIGIBLE_PUBLICATION_OBSERVATION','info');
  const lastSuccess=serving?.mode==='legacy'?legacy?.last_successful_at:serving?.mode==='v2'?selectedState?.last_success_at:null;
  const successAge=age(lastSuccess);
  if(!lastSuccess)signal('NO_SYNC_SUCCESS_RECORDED','info');
  // Scheduler is deliberately off: expose stale ages without pretending a daily job was missed.
  if(profileAge!==null&&profileAge>26*3600||publicationAge!==null&&publicationAge>26*3600)signal('DATA_AGE_ABOVE_REFERENCE','info');
  signal('SCHEDULER_OFF_MANUAL_COLLECTION','info');
  let quota:Row={status:'unknown',reason:'BUDGET_NOT_BOUND',used:null,remaining:null,limit:null,usedPercent:null,blockedUntil:null,windowEnd:null};
  if(binding.budgetId){
    const bucket=(await query(`SELECT provider,status,request_limit,used,remaining,window_start,window_end,approved_until,audit_expires_at,blocked_until FROM analytics_v2.provider_budgets WHERE id=$1`,[binding.budgetId])).rows[0];
    if(!bucket||bucket.provider!=='tiktok_rapidapi')quota.reason='BOUND_BUDGET_UNAVAILABLE';
    else{
      const expired=[bucket.window_end,bucket.approved_until,bucket.audit_expires_at].some(d=>!iso(d)||new Date(d).getTime()<=at);
      const blocked=iso(bucket.blocked_until)!==null&&new Date(bucket.blocked_until).getTime()>at;
      const unknown=bucket.request_limit==null||bucket.remaining==null;
      const unavailable=expired||blocked||bucket.status!=='approved'||!iso(bucket.window_start)||new Date(bucket.window_start).getTime()>at;
      const available=!unavailable&&!unknown&&bucket.remaining>0&&bucket.used<bucket.request_limit;
      const percent=bucket.request_limit>0?Math.round(bucket.used*10000/bucket.request_limit)/100:null;
      quota={status:unavailable?'blocked':unknown?'unknown':available?'available':'blocked',reason:unavailable?'BUDGET_UNAVAILABLE':unknown?'BUDGET_CAPACITY_UNKNOWN':available?null:'BUDGET_UNAVAILABLE',used:bucket.used,remaining:bucket.remaining,limit:bucket.request_limit,usedPercent:percent,blockedUntil:iso(bucket.blocked_until),windowEnd:iso(bucket.window_end)};
      if(unavailable||!available&&!unknown)signal('QUOTA_BLOCKED','critical');
      else if(percent!==null&&percent>=90)signal('QUOTA_USAGE_HIGH','critical');
      else if(percent!==null&&percent>=80)signal('QUOTA_USAGE_HIGH','warning');
    }
  }
  if(quota.status==='unknown')signal('QUOTA_UNKNOWN','warning');
  const latest=serving?.mode==='legacy'
    ? (await query(`SELECT status,finished_at,error_code,true AS evidence_available FROM public.sync_runs WHERE username=$1 ORDER BY started_at DESC,id DESC LIMIT 1`,[binding.username])).rows[0]
    : (await query(`SELECT status,finished_at,CASE WHEN audit_expires_at<=$3 THEN NULL ELSE error_code END AS error_code,(audit_expires_at IS NULL OR audit_expires_at>$3) AS evidence_available FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2 AND mode<>'legacy_import' ORDER BY started_at DESC,id DESC LIMIT 1`,params)).rows[0];
  if(latest&&['failed','partial'].includes(latest.status))signal('LATEST_SYNC_UNSUCCESSFUL','warning');
  const severity=signals.some(s=>s.level==='critical')?'critical':signals.some(s=>s.level==='warning')?'warning':'maintenance';
  return {
    schemaVersion:1,scope:'verified-local-staging',checkedAt:now.toISOString(),validUntil:new Date(at+60000).toISOString(),severity,
    schedulerMode:'off',automaticActions:false,notificationsConfigured:false,
    serving:{available:serving!==null,mode:serving?.mode??null,readOnly:serving?.readOnly??null,writer:owner?.writer??null},
    sync:{lastSuccessfulAt:iso(lastSuccess),successAgeSeconds:successAge,latestRun:latest?{reader:serving?.mode??'v2',status:latest.status,finishedAt:iso(latest.finished_at),evidenceAvailable:latest.evidence_available,errorCode:latest.error_code?safeRunCode(latest.error_code):null}:null},
    freshness:{basis:'eligible-v2-observations',automaticSyncExpected:false,referenceAgeSeconds:26*3600,profileFetchedAt:metadata?iso(profile):null,profileAgeSeconds:profileAge,publicationFetchedAt:metadata?iso(publication):null,publicationAgeSeconds:publicationAge},
    workers:{running:running.length,activeV2Leases:activeV2.length,activeLegacyLease:legacyActive},quota,signals,
  };
}
