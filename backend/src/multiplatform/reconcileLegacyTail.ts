import type { DatabaseQuery } from '../config/db';
import { legacyCounter } from './contracts';
type Row = Record<string, any>;
class RejectRow extends Error {}
const timestamp = (value: unknown, required = false): unknown => {
 if (value == null) { if (required) throw new RejectRow('missing_timestamp'); return null; }
 if (!(value instanceof Date) && typeof value !== 'string' || !Number.isFinite(new Date(value as string).getTime())) throw new RejectRow('invalid_timestamp');
 return value;
};
export async function archiveObservationMapping(query: DatabaseQuery, o: {workspaceId:string;sourceInstance:string;entity:'channel_daily_stats'|'video_stats';legacyId:string;targetId:string;sourceFingerprint:string}) {
 await query(`INSERT INTO analytics_v2.legacy_observation_revisions(workspace_id,source_instance,entity,legacy_id,account_observation_id,publication_observation_id,source_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(source_instance,entity,legacy_id,${o.entity==='channel_daily_stats'?'account_observation_id':'publication_observation_id'}) DO NOTHING`,[o.workspaceId,o.sourceInstance,o.entity,o.legacyId,o.entity==='channel_daily_stats'?o.targetId:null,o.entity==='video_stats'?o.targetId:null,o.sourceFingerprint]);
}
/** Pinned connection required. Caller freezes legacy acceptance and drains workers first. */
export async function reconcileLegacyTail(query: DatabaseQuery, options: {workspaceId:string;accountId:string;sourceInstance:string;policyVersionId:string}): Promise<{inserted:number;updated:number;unchanged:number}> {
 const {workspaceId:workspace,accountId,sourceInstance:source,policyVersionId:policyId}=options;
 if (!source || source.length>512) throw new Error('Invalid source instance');
 const result={inserted:0,updated:0,unchanged:0};
 const one=async(sql:string,values?:unknown[]):Promise<Row> => (await query(sql,values)).rows[0];
 const insert=async(table:string,data:Row):Promise<string> => (await one(`INSERT INTO analytics_v2.${table} (${Object.keys(data).join(',')}) VALUES (${Object.keys(data).map((_,i)=>'$'+(i+1)).join(',')}) RETURNING id`,Object.values(data))).id;
 const mapped=async(entity:string,id:unknown) => {
  const m=await one('SELECT * FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity=$2 AND legacy_id=$3',[source,entity,String(id)]);
  if(m && m.workspace_id!==workspace) throw new Error('Mapping workspace mismatch');
  return m;
 };
 const mapping=async(entity:string,id:unknown,target:string,fingerprint:string,w:string) => {await query('INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,$2,$3,$4,$5,$6)',[w,source,entity,String(id),target,fingerprint]);};
 const writeMetadata=async(table:string,old:Row|undefined,data:Row) => {
  if(!old) return insert(table,data);
  const keys=Object.keys(data);
  const r=await query(`UPDATE analytics_v2.${table} SET ${keys.map((k,i)=>k+'=$'+(i+1)).join(',')} WHERE workspace_id=$${keys.length+1} AND id=$${keys.length+2} RETURNING id`,[...Object.values(data),workspace,old.target_id]);
  if(!r.rows.length) throw new Error('Mapped metadata target missing');
  return old.target_id;
 };
 await query('BEGIN');
 try {
  const ownership=await one('SELECT *,lease_expires_at>clock_timestamp() AS active FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',[workspace,accountId]);
  if(!ownership || ownership.writer!=='paused' || ownership.active) throw new Error('Legacy acceptance must be paused and drained');
  const account=await one('SELECT * FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2',[workspace,accountId]);
  const root=await one("SELECT * FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND source_instance=$2 AND entity='channels' AND target_id=$3",[workspace,source,accountId]);
  if(!account || account.platform!=='tiktok' || !root) throw new Error('Account source mapping missing');
  const legacyAccount=await one('SELECT username FROM public.channels WHERE id=$1',[root.legacy_id]);
  if(!legacyAccount) throw new Error('Legacy account missing');
  if((await query('SELECT username FROM public.channel_sync_state WHERE username IN ($1,$2) AND lease_expires_at>clock_timestamp() FOR UPDATE',[account.current_handle,legacyAccount.username])).rows.length) throw new Error('Legacy lease still active');
  if((await query('SELECT account_id FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND lease_expires_at>clock_timestamp() FOR UPDATE',[workspace,accountId])).rows.length) throw new Error('V2 lease still active');
  const policy=await one('SELECT * FROM analytics_v2.source_policy_versions WHERE id=$1',[policyId]);
  if(!policy || !policy.access_basis || !Array.isArray(policy.allowed_operations) || !['import','verify'].every(op=>policy.allowed_operations.includes(op))) throw new Error('Policy does not authorize import and verification');
  const expiry=(at:unknown)=>at==null || policy.retention_days==null ? null:new Date(new Date(at as string).getTime()+policy.retention_days*86400000);
  for(const entity of ['channels','videos','channel_daily_stats','video_stats']) {
   const condition=entity==='channels'?'s.id=$1':entity==='video_stats'?'s.video_id IN (SELECT id FROM public.videos WHERE channel_id=$1)':'s.channel_id=$1';
   const rows=(await query(`SELECT row_to_json(s) AS data,md5(row_to_json(s)::text) AS fingerprint FROM public.${entity} s WHERE ${condition} ORDER BY s.id`,[root.legacy_id])).rows;
   if(entity==='channels' && rows.length!==1) throw new Error('Legacy account missing');
   const runs=new Map<string,string>();
   for(const item of rows) {
    const r=item.data as Row;
    const old=await mapped(entity,r.id);
    const table=entity==='channels'?'platform_accounts':entity==='videos'?'publications':entity==='channel_daily_stats'?'account_observations':'publication_observations';
    if(old) {
     const target=await one(`SELECT * FROM analytics_v2.${table} WHERE workspace_id=$1 AND id=$2`,[workspace,old.target_id]);
     if(!target || (entity==='channels'?target.id:target.account_id)!==accountId) throw new Error('Mapped target account mismatch');
     if(old.source_fingerprint===item.fingerprint) {result.unchanged++;continue;}
    }
      let target: string;
      if (entity === 'channels') {
       timestamp(r.created_at);
       let creator = (await mapped('creators',r.id))?.target_id;
       if (!creator) { creator = await insert('creators',{workspace_id: workspace,display_name:r.display_name ?? r.username}); await mapping('creators',r.id,creator,'scaffold-v1',workspace); }
       target = await writeMetadata('platform_accounts',old, {workspace_id:workspace,creator_id:creator,platform:'tiktok',current_handle:r.username,identity_status:'handle_only',display_name:r.display_name,avatar_url:r.avatar_url,is_verified:r.is_verified,source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,legacy_metadata:JSON.stringify({created_at:r.created_at}),created_at:timestamp(r.created_at),metadata_fetched_at:timestamp(r.created_at),metadata_expires_at:expiry(r.created_at)});
      } else if (entity === 'videos') {
       const parent = await mapped('channels',r.channel_id);
       if (!parent) throw new RejectRow('missing_parent');
       const account = await one('SELECT creator_id FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2',[workspace,parent.target_id]);
       if(!account || parent.target_id!==accountId) throw new Error('Parent account mismatch');
       let duration: string | null;
       try { const value=legacyCounter(r.duration).value; duration=value===null ? null : legacyCounter((BigInt(value)*1000n).toString()).value; } catch { throw new RejectRow('invalid_duration'); }
       target = await writeMetadata('publications',old,{workspace_id:workspace,creator_id:account.creator_id,account_id:parent.target_id,platform:'tiktok',external_publication_id:r.video_id,description:r.caption,duration_ms:duration,thumbnail_url:r.cover_url,published_at:timestamp(r.posted_at),source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,legacy_metadata:JSON.stringify({created_at:r.created_at}),created_at:timestamp(r.created_at),metadata_fetched_at:timestamp(r.created_at),metadata_expires_at:expiry(r.created_at)});
      } else {
       const isAccount = entity === 'channel_daily_stats';
       const parent = await mapped(isAccount ? 'channels':'videos',isAccount ? r.channel_id:r.video_id);
       if (!parent) throw new RejectRow('missing_parent');
       const accountId = isAccount ? parent.target_id : (await one('SELECT account_id FROM analytics_v2.publications WHERE id=$1',[parent.target_id])).account_id;
       if(accountId!==options.accountId) throw new Error('Observation parent account mismatch');
       const fetched = timestamp(r.fetched_at,true);
       const values: Row = {}; const statuses: Row = {};
       const counters: Row = isAccount ? {audience_count:r.followers,views_count:null,likes_count:r.total_likes,publications_count:r.video_count} : {views_count:r.views,likes_count:r.likes,comments_count:r.comments,shares_count:r.shares,saves_count:r.favorites};
       for (const [key,value] of Object.entries(counters)) { try { values[key]=legacyCounter(value).value; } catch { throw new RejectRow('invalid_counter'); } statuses[key]= isAccount && key==='views_count' ? 'unsupported':'legacy_unknown'; }
       let run = runs.get(accountId);
       if (!run) run = await insert('ingestion_runs',{workspace_id:workspace,account_id:accountId,provider:policy.provider,source,mode:'legacy_import',status:'success',finished_at:new Date(),policy_version:policyId,access_basis:policy.access_basis});
       target = await insert(isAccount ? 'account_observations':'publication_observations',{workspace_id:workspace,account_id:accountId,...(isAccount ? {audience_kind:'followers'}:{publication_id:parent.target_id}),ingestion_run_id:run,run_mode:'legacy_import',observation_key:entity+':'+r.id,observed_at:fetched,fetched_at:fetched,record_date:r.record_date ?? null,observation_time_basis:'fetched_at',source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,metric_status:JSON.stringify(statuses),metric_definitions:JSON.stringify(Object.fromEntries(Object.keys(statuses).map(key=>[key,'v1']))),expires_at:expiry(fetched),...values});
       runs.set(accountId,run);
      }

    if(old) {
     if(entity==='channel_daily_stats' || entity==='video_stats') await archiveObservationMapping(query,{workspaceId:workspace,sourceInstance:source,entity,legacyId:String(r.id),targetId:old.target_id,sourceFingerprint:old.source_fingerprint});
     await query('UPDATE analytics_v2.legacy_mappings SET target_id=$1,source_fingerprint=$2 WHERE workspace_id=$3 AND source_instance=$4 AND entity=$5 AND legacy_id=$6',[target,item.fingerprint,workspace,source,entity,String(r.id)]);
     result.updated++;
    } else {await mapping(entity,r.id,target,item.fingerprint,workspace);result.inserted++;}
   }
  }
  await query('COMMIT');return result;
 } catch(error) {await query('ROLLBACK');throw error;}
}
