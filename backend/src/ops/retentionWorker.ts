import type {DatabaseQuery} from '../config/db';
import {transaction} from '../multiplatform/tiktokWriter';
/** Generated only from internal SQL identifiers, never request input. */
export function expiredSQL(alias:string,policy:string,expiry:string,fetched:string,at:string){
 return `(${alias}.${expiry}<=${at} OR ${policy}.expires_at<=${at} OR (${policy}.retention_days IS NOT NULL AND (${alias}.${fetched} IS NULL OR ${alias}.${fetched}+make_interval(days=>${policy}.retention_days)<=${at})))`;
}
export function eligibleSQL(alias:string,policy:string,expiry:string,fetched:string,at:string){
 return `((${alias}.${expiry} IS NULL OR ${alias}.${expiry}>${at}) AND (${policy}.expires_at IS NULL OR ${policy}.expires_at>${at}) AND (${policy}.retention_days IS NULL OR (${alias}.${fetched} IS NOT NULL AND ${alias}.${fetched}+make_interval(days=>${policy}.retention_days)>${at})))`;
}
/** One pinned connection, one bounded batch; no scheduler or default database. Counts exclude cascading revision edges. */
export async function purgeRetentionBatch(query:DatabaseQuery,options:{limit?:number;now?:Date}={}){
 const limit=options.limit??100,now=options.now??new Date();
 if(!Number.isInteger(limit)||limit<1||limit>1000||!Number.isFinite(now.getTime()))throw Error('INVALID_RETENTION_BATCH');
 return transaction(query,async()=>{
  await query('SELECT pg_advisory_xact_lock(72618180)');
  const counts:Record<string,number>={};
  const select=async(table:string,expiry:string,fetched:string,extra='')=>(await query(`SELECT o.id,o.workspace_id FROM analytics_v2.${table} o JOIN analytics_v2.source_policy_versions p ON p.id=o.policy_version
   WHERE ${expiredSQL('o','p',expiry,fetched,'$1')} ${extra} ORDER BY o.id LIMIT $2 FOR UPDATE OF o`,[now,limit])).rows;
  for(const [table,entity] of [['account_observations','channel_daily_stats'],['publication_observations','video_stats']]){
   // An observation of expired publication metadata must go even when its own lifetime is longer.
   const extra=table==='publication_observations'?`OR EXISTS(SELECT 1 FROM analytics_v2.publications pub JOIN analytics_v2.source_policy_versions pp ON pp.id=pub.policy_version WHERE pub.id=o.publication_id AND ${expiredSQL('pub','pp','metadata_expires_at','metadata_fetched_at','$1')})`:'';
   const rows=await select(table,'expires_at','fetched_at',extra);counts[table]=rows.length;
   for(const row of rows){
    await query('DELETE FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND entity=$2 AND target_id=$3',[row.workspace_id,entity,row.id]);
    await query(`DELETE FROM analytics_v2.${table} WHERE workspace_id=$1 AND id=$2`,[row.workspace_id,row.id]);
   }
  }
  const publications=await select('publications','metadata_expires_at','metadata_fetched_at',`AND NOT EXISTS(SELECT 1 FROM analytics_v2.publication_observations obs WHERE obs.publication_id=o.id)`);
  counts.publications=publications.length;
  for(const row of publications){
   await query(`DELETE FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND entity='videos' AND target_id=$2`,[row.workspace_id,row.id]);
   await query('DELETE FROM analytics_v2.content_group_items WHERE workspace_id=$1 AND publication_id=$2',[row.workspace_id,row.id]);
   await query('DELETE FROM analytics_v2.publications WHERE workspace_id=$1 AND id=$2',[row.workspace_id,row.id]);
  }
  const accounts=await select('platform_accounts','metadata_expires_at','metadata_fetched_at',`AND (o.current_handle IS NOT NULL OR o.external_account_id IS NOT NULL OR o.display_name IS NOT NULL OR o.avatar_url IS NOT NULL OR o.is_verified IS NOT NULL OR o.legacy_metadata<>'{}'::jsonb)`);
  counts.accounts=accounts.length;
  for(const row of accounts){
   await query(`DELETE FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND entity='channels' AND target_id=$2`,[row.workspace_id,row.id]);
   await query(`UPDATE analytics_v2.platform_accounts SET current_handle=NULL,external_account_id=NULL,identity_status='handle_only',display_name=NULL,avatar_url=NULL,is_verified=NULL,legacy_metadata='{}' WHERE workspace_id=$1 AND id=$2`,[row.workspace_id,row.id]);
  }
  const audits=(await query('DELETE FROM analytics_v2.request_reservations WHERE id IN(SELECT id FROM analytics_v2.request_reservations WHERE expires_at<=$1 ORDER BY id LIMIT $2) RETURNING id',[now,limit])).rows;
  counts.reservations=audits.length;
  const progress=(await query(`UPDATE analytics_v2.ingestion_runs SET pages_processed=NULL,sweep_completed=NULL,profile_saved=NULL,videos_processed=NULL,error_message_safe=NULL,error_code='EVIDENCE_EXPIRED'
    WHERE id IN(SELECT id FROM analytics_v2.ingestion_runs WHERE audit_expires_at<=$1 AND (pages_processed IS NOT NULL OR sweep_completed IS NOT NULL OR profile_saved IS NOT NULL OR videos_processed IS NOT NULL OR error_message_safe IS NOT NULL) ORDER BY id LIMIT $2) RETURNING id`,[now,limit])).rows;
  counts.run_progress=progress.length;
  const removed=Object.values(counts).reduce((a,b)=>a+b,0);
  await query(`INSERT INTO analytics_v2.retention_checkpoints(singleton,last_completed_at,removed_rows) VALUES(true,$1,$2) ON CONFLICT(singleton) DO UPDATE SET last_completed_at=$1,removed_rows=$2`,[now,removed]);
  return {completedAt:now.toISOString(),counts,removed,morePossible:Object.values(counts).some(n=>n===limit)};
 });
}
