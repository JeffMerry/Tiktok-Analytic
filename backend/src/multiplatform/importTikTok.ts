import type { DatabaseQuery } from '../config/db';
import { legacyCounter, type ImportReport } from './contracts';

type Options = { sourceInstance: string; backupSha256: string; batchSize?: number; dryRun: boolean; policyVersionId: string };
const entities = ['channels', 'videos', 'channel_daily_stats', 'video_stats'] as const;
type Row = Record<string, any>;
class RejectRow extends Error {}
const timestamp = (value: unknown, required = false): unknown => {
 if (value === undefined || value === null) { if (required) throw new RejectRow('missing_timestamp'); return null; }
 if (!(value instanceof Date) && typeof value !== 'string') throw new RejectRow('invalid_timestamp');
 if (!Number.isFinite(new Date(value as string).getTime())) throw new RejectRow('invalid_timestamp');
 return value;
};

/** query must be pinned to one staging connection for the complete invocation. */
export async function importLegacyTikTok(query: DatabaseQuery, options: Options): Promise<ImportReport & { legacyProvenance?: { syncRuns: Row[]; syncState: Row[] } }> {
 const {sourceInstance: source, backupSha256: checksum, policyVersionId: policyId} = options;
 const size = options.batchSize ?? 1000;
 if (!source || source.length > 512 || !/^[a-f0-9]{64}$/i.test(checksum) || !/^[a-f0-9-]{36}$/i.test(policyId) || !Number.isInteger(size) || size < 1 || size > 100000) throw new Error('Invalid import options');
 const report: ImportReport = { migrated: {}, unchanged: {}, rejected: [] };
 const one = async (sql: string, values?: unknown[]): Promise<Row> => (await query(sql, values)).rows[0];
 const insert = async (table: string, data: Row): Promise<string> => {
  const keys = Object.keys(data);
  return (await one(`INSERT INTO analytics_v2.${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$'+(i+1)).join(',')}) RETURNING id`, Object.values(data))).id;
 };
 const mapped = (entity: string, id: unknown) => one('SELECT * FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity=$2 AND legacy_id=$3', [source, entity, String(id)]);
 const mapping = async (entity: string, id: unknown, target: string, fingerprint: string, workspace: string) => { await query('INSERT INTO analytics_v2.legacy_mappings (workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES ($1,$2,$3,$4,$5,$6)', [workspace, source, entity, String(id), target, fingerprint]); };
 let transaction = false;
 await query('SELECT pg_advisory_lock(hashtextextended($1,0))', ['legacy-import:'+source]);
 try {
  const policy = await one('SELECT * FROM analytics_v2.source_policy_versions WHERE id=$1', [policyId]);
  if (!policy || policy.provider !== 'tiktok_rapidapi' || !policy.access_basis || !Array.isArray(policy.allowed_operations) || !['import','verify'].every(op => policy.allowed_operations.includes(op))) throw new Error('Policy does not authorize import and verification');
  const expiry = (at: unknown) => at == null || policy.retention_days == null ? null : new Date(new Date(at as string).getTime()+policy.retention_days*86400000);
  Object.assign(report, {legacyProvenance: {
   syncRuns: (await query('SELECT id,username,source,mode,status,report_date,started_at,finished_at,profile_saved,videos_processed,pages_processed,api_requests,sweep_completed,error_code FROM public.sync_runs ORDER BY started_at,id')).rows,
   syncState: (await query('SELECT username,active_run_id,lease_expires_at,older_cursor,older_due_at,last_successful_at,last_sweep_completed_at,last_daily_sync_date FROM public.channel_sync_state ORDER BY username')).rows,
  }});
  const prior = await one('SELECT backup_sha256 FROM analytics_v2.import_batches WHERE source_instance=$1 LIMIT 1', [source]);
  if (prior && prior.backup_sha256 !== checksum) throw new Error('Source backup checksum mismatch');
  await query('BEGIN'); transaction = true;
  let workspace = (await mapped('workspaces', 'default'))?.target_id;
  if (!workspace) { workspace = await insert('workspaces', {name: 'Legacy TikTok: '+source}); await mapping('workspaces','default',workspace,'scaffold-v1',workspace); }
  await query("INSERT INTO analytics_v2.import_batches (workspace_id,source_instance,backup_sha256) VALUES ($1,$2,$3) ON CONFLICT (source_instance,backup_sha256) DO NOTHING", [workspace,source,checksum]);
  if (!options.dryRun) { await query('COMMIT'); transaction = false; }
  for (const entity of entities) {
   let last = '0';
   while (true) {
    const rows = (await query(`SELECT row_to_json(s) AS data, md5(row_to_json(s)::text) AS fingerprint FROM public.${entity} s WHERE id > $1 ORDER BY id LIMIT $2`, [last,size])).rows;
    if (!rows.length) break;
    if (!options.dryRun) { await query('BEGIN'); transaction = true; }
    const runs = new Map<string,string>();
    for (const item of rows) {
     const r = item.data as Row;
     await query('SAVEPOINT import_row');
     try {
      const old = await mapped(entity,r.id);
      if (old) {
       if (old.source_fingerprint !== item.fingerprint) throw new Error('Mapped source fingerprint mismatch');
       const table = entity === 'channels' ? 'platform_accounts' : entity === 'videos' ? 'publications' : entity === 'channel_daily_stats' ? 'account_observations' : 'publication_observations';
       if (!(await one(`SELECT id FROM analytics_v2.${table} WHERE id=$1`,[old.target_id]))) throw new Error('Mapped target is missing');
       report.unchanged[entity] = (report.unchanged[entity] ?? 0)+1;
       await query('RELEASE SAVEPOINT import_row'); continue;
      }
      let target: string;
      if (entity === 'channels') {
       timestamp(r.created_at);
       let creator = (await mapped('creators',r.id))?.target_id;
       if (!creator) { creator = await insert('creators',{workspace_id: workspace,display_name:r.display_name ?? r.username}); await mapping('creators',r.id,creator,'scaffold-v1',workspace); }
       target = await insert('platform_accounts', {workspace_id:workspace,creator_id:creator,platform:'tiktok',current_handle:r.username,identity_status:'handle_only',display_name:r.display_name,avatar_url:r.avatar_url,is_verified:r.is_verified,source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,legacy_metadata:JSON.stringify({created_at:r.created_at}),created_at:timestamp(r.created_at),metadata_fetched_at:timestamp(r.created_at),metadata_expires_at:expiry(r.created_at)});
      } else if (entity === 'videos') {
       const parent = await mapped('channels',r.channel_id);
       if (!parent) throw new RejectRow('missing_parent');
       const account = await one('SELECT creator_id FROM analytics_v2.platform_accounts WHERE id=$1',[parent.target_id]);
       let duration: string | null;
       try { const value=legacyCounter(r.duration).value; duration=value===null ? null : legacyCounter((BigInt(value)*1000n).toString()).value; } catch { throw new RejectRow('invalid_duration'); }
       target = await insert('publications',{workspace_id:workspace,creator_id:account.creator_id,account_id:parent.target_id,platform:'tiktok',external_publication_id:r.video_id,description:r.caption,duration_ms:duration,thumbnail_url:r.cover_url,published_at:timestamp(r.posted_at),source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,legacy_metadata:JSON.stringify({created_at:r.created_at}),created_at:timestamp(r.created_at),metadata_fetched_at:timestamp(r.created_at),metadata_expires_at:expiry(r.created_at)});
      } else {
       const isAccount = entity === 'channel_daily_stats';
       const parent = await mapped(isAccount ? 'channels':'videos',isAccount ? r.channel_id:r.video_id);
       if (!parent) throw new RejectRow('missing_parent');
       const accountId = isAccount ? parent.target_id : (await one('SELECT account_id FROM analytics_v2.publications WHERE id=$1',[parent.target_id])).account_id;
       const fetched = timestamp(r.fetched_at,true);
       const values: Row = {}; const statuses: Row = {};
       const counters: Row = isAccount ? {audience_count:r.followers,views_count:null,likes_count:r.total_likes,publications_count:r.video_count} : {views_count:r.views,likes_count:r.likes,comments_count:r.comments,shares_count:r.shares,saves_count:r.favorites};
       for (const [key,value] of Object.entries(counters)) { try { values[key]=legacyCounter(value).value; } catch { throw new RejectRow('invalid_counter'); } statuses[key]= isAccount && key==='views_count' ? 'unsupported':'legacy_unknown'; }
       let run = runs.get(accountId);
       if (!run) run = await insert('ingestion_runs',{workspace_id:workspace,account_id:accountId,provider:policy.provider,source,mode:'legacy_import',status:'success',finished_at:new Date(),policy_version:policyId,access_basis:policy.access_basis});
       target = await insert(isAccount ? 'account_observations':'publication_observations',{workspace_id:workspace,account_id:accountId,...(isAccount ? {audience_kind:'followers'}:{publication_id:parent.target_id}),ingestion_run_id:run,run_mode:'legacy_import',observation_key:entity+':'+r.id,observed_at:fetched,fetched_at:fetched,record_date:r.record_date ?? null,observation_time_basis:'fetched_at',source_provider:policy.provider,access_basis:policy.access_basis,policy_version:policyId,metric_status:JSON.stringify(statuses),metric_definitions:JSON.stringify(Object.fromEntries(Object.keys(statuses).map(key=>[key,'v1']))),expires_at:expiry(fetched),...values});
       runs.set(accountId,run);
      }
      await mapping(entity,r.id,target,item.fingerprint,workspace);
      report.migrated[entity]=(report.migrated[entity] ?? 0)+1;
      await query('RELEASE SAVEPOINT import_row');
     } catch (error) {
      await query('ROLLBACK TO SAVEPOINT import_row'); await query('RELEASE SAVEPOINT import_row');
      const code = (error as {code?:string}).code;
      const safeReason = error instanceof RejectRow ? error.message : code === '22001' ? 'metadata_too_long' : code === '23505' ? 'identity_conflict' : code === '23514' ? 'invalid_value' : code === '22007' || code === '22008' ? 'invalid_timestamp' : null;
      if (!safeReason) throw error;
      report.rejected.push({entity,legacyId:String(r.id),reason:safeReason});
     }
    }
    last = String(rows.at(-1)!.data.id);
    await query("UPDATE analytics_v2.import_batches SET high_water_ids=jsonb_set(high_water_ids,ARRAY[$1::text],to_jsonb($2::text)), progress=$3::jsonb,rejected_count=$4,status='running' WHERE source_instance=$5 AND backup_sha256=$6", [entity,last,JSON.stringify(report.migrated),report.rejected.length,source,checksum]);
    if (!options.dryRun) { await query('COMMIT'); transaction=false; }
   }
  }
  if (!options.dryRun) { await query('BEGIN'); transaction=true; }
  await query("UPDATE analytics_v2.import_batches SET status=$3,finished_at=now() WHERE source_instance=$1 AND backup_sha256=$2",[source,checksum,report.rejected.length ? 'failed':'complete']);
  await query(options.dryRun ? 'ROLLBACK':'COMMIT'); transaction=false;
  return report;
 } finally {
  try { if (transaction) await query('ROLLBACK'); }
  finally { await query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['legacy-import:'+source]); }
 }
}


