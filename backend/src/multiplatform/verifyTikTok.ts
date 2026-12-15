import type { DatabaseQuery } from '../config/db';
import { getOverview } from '../services/overviewModel';
import { readV2TikTokOverview } from './readTikTokOverview';

export const legacyEntities = ['channels','videos','channel_daily_stats','video_stats'] as const;
export async function legacyFingerprints(query: DatabaseQuery) {
  const result: Record<string, { rows: number; fingerprint: string }> = {};
  for (const entity of legacyEntities) {
    const r = await query(`SELECT count(*)::integer AS rows,md5(COALESCE(string_agg(md5(row_to_json(s)::text),'' ORDER BY s.id),'')) AS fingerprint FROM public.${entity} s`);
    result[entity] = r.rows[0] as { rows: number; fingerprint: string };
  }
  return result;
}
function normalized(value: any): any {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:/.test(value) && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,normalized(value[k])]));
  return value;
}
const equal = (a: unknown,b: unknown) => JSON.stringify(normalized(a))===JSON.stringify(normalized(b));

export async function verifyLegacyTikTok(query: DatabaseQuery, sourceInstance: string, now = new Date()) {
  const mismatches: { entity: string; legacyId: string; fields: string[] }[] = [];
  const counts: Record<string, number> = {};
  let checkedRows = 0;
  const projections: Record<string,{ table: string; fields: string }> = {
    channels: {table:'platform_accounts',fields:`t.current_handle AS username,t.display_name,t.avatar_url,t.is_verified,t.created_at`},
    videos: {table:'publications',fields:`(SELECT legacy_id::integer FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity='channels' AND target_id=t.account_id) AS channel_id,t.external_publication_id AS video_id,t.description AS caption,(t.duration_ms/1000)::integer AS duration,t.thumbnail_url AS cover_url,t.published_at AS posted_at,t.created_at`},
    channel_daily_stats: {table:'account_observations',fields:`(SELECT legacy_id::integer FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity='channels' AND target_id=t.account_id) AS channel_id,t.audience_count::integer AS followers,t.likes_count::integer AS total_likes,t.publications_count::integer AS video_count,t.record_date,t.fetched_at`},
    video_stats: {table:'publication_observations',fields:`(SELECT legacy_id::integer FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity='videos' AND target_id=t.publication_id) AS video_id,t.views_count::integer AS views,t.likes_count::integer AS likes,t.comments_count::integer AS comments,t.shares_count::integer AS shares,t.saves_count::integer AS favorites,t.fetched_at`},
  };
  for (const entity of legacyEntities) {
    const p = projections[entity];
    let after = 0; counts[entity]=0;
    while (true) {
      const rows = await query(`SELECT s.id::text AS legacy_id,to_jsonb(s) AS source,to_jsonb(v) AS target,m.target_id,
        m.source_fingerprint=md5(row_to_json(s)::text) AS fingerprint_matches${entity==='videos' ? `,
        (SELECT q.duration_ms IS NOT DISTINCT FROM s.duration::bigint*1000 FROM analytics_v2.publications q WHERE q.id=m.target_id) AS duration_valid` : ''}${entity==='channels' ? `,
        (SELECT q.identity_status='handle_only' AND q.external_account_id IS NULL AND q.platform='tiktok' FROM analytics_v2.platform_accounts q WHERE q.id=m.target_id) AS identity_valid` : ''}${entity.includes('stats') ? `,
        (SELECT jsonb_build_object('metric_status',q.metric_status,'same_time',q.observed_at=q.fetched_at,'run_mode',q.run_mode,
          'observation_key',q.observation_key,'source_provider',q.source_provider,'policy_version',q.policy_version,
          'source_matches',r.source=$1,'expiry_valid',q.expires_at IS NOT DISTINCT FROM
            CASE WHEN p.retention_days IS NULL THEN NULL ELSE q.fetched_at+p.retention_days*interval '1 day' END)
          FROM analytics_v2.${p.table} q JOIN analytics_v2.ingestion_runs r ON r.id=q.ingestion_run_id
          JOIN analytics_v2.source_policy_versions p ON p.id=q.policy_version WHERE q.id=m.target_id) AS quality` : ''}
        FROM public.${entity} s LEFT JOIN analytics_v2.legacy_mappings m ON m.source_instance=$1 AND m.entity=$2 AND m.legacy_id=s.id::text
        LEFT JOIN LATERAL (SELECT m.legacy_id::integer AS id,${p.fields} FROM analytics_v2.${p.table} t WHERE t.id=m.target_id AND t.workspace_id=m.workspace_id) v ON true
        WHERE s.id>$3 ORDER BY s.id LIMIT 1000`, [sourceInstance,entity,after]);
      if (!rows.rows.length) break;
      for (const r of rows.rows) {
        checkedRows++; counts[entity]++;
        const fields = !r.target ? ['missing_target'] : Object.keys(r.source).filter(k=>!equal(r.source[k],r.target[k]));
        if (!r.fingerprint_matches) fields.push('source_fingerprint');
        if (entity==='videos' && !r.duration_valid) fields.push('duration_ms');
        if (entity==='channels' && !r.identity_valid) fields.push('identity');
        if (entity.includes('stats') && r.target_id) {
          const q = r.quality;
          if (!q || !q.same_time || !q.source_matches || !q.expiry_valid || q.run_mode!=='legacy_import' || q.observation_key!==`${entity}:${r.legacy_id}` || !q.policy_version || !q.source_provider) fields.push('provenance');
          if (q && Object.entries(q.metric_status).some(([k,v])=>v!==(entity==='channel_daily_stats'&&k==='views_count'?'unsupported':'legacy_unknown'))) fields.push('metric_status');
        }
        if (fields.length) mismatches.push({entity,legacyId:r.legacy_id,fields});
      }
      after=Number(rows.rows.at(-1)!.legacy_id);
    }
    const extras = await query(`SELECT legacy_id FROM analytics_v2.legacy_mappings m WHERE source_instance=$1 AND entity=$2 AND NOT EXISTS(SELECT 1 FROM public.${entity} s WHERE s.id::text=m.legacy_id)`,[sourceInstance,entity]);
    for (const row of extras.rows) mismatches.push({entity,legacyId:row.legacy_id,fields:['missing_source']});
    if (entity.includes('stats')) {
      const unmapped = await query(`SELECT t.id FROM analytics_v2.${p.table} t JOIN analytics_v2.ingestion_runs r ON r.id=t.ingestion_run_id
        WHERE r.source=$1 AND r.mode='legacy_import' AND NOT EXISTS(SELECT 1 FROM analytics_v2.legacy_mappings m WHERE m.source_instance=$1 AND m.entity=$2 AND m.target_id=t.id AND m.workspace_id=t.workspace_id)
        AND NOT EXISTS(SELECT 1 FROM analytics_v2.legacy_observation_revisions h WHERE h.source_instance=$1 AND h.entity=$2 AND h.workspace_id=t.workspace_id AND ${entity==='channel_daily_stats'?'h.account_observation_id':'h.publication_observation_id'}=t.id)`,[sourceInstance,entity]);
      for (const row of unmapped.rows) mismatches.push({entity,legacyId:row.id,fields:['unmapped_target']});
    }
  }
  const channels = await query(`SELECT c.id::text AS legacy_id,c.username,m.target_id FROM public.channels c JOIN analytics_v2.legacy_mappings m ON m.source_instance=$1 AND m.entity='channels' AND m.legacy_id=c.id::text`,[sourceInstance]);
  for (const c of channels.rows) for (const days of [7,30,90]) {
    if (!equal(await getOverview(c.username,days,query,now),await readV2TikTokOverview(query,c.target_id,days,now))) mismatches.push({entity:'overview',legacyId:c.legacy_id,fields:[`${days}_days`]});
  }
  const rejected = await query(`SELECT rejected_count::text FROM analytics_v2.import_batches WHERE source_instance=$1`,[sourceInstance]);
  if (!rejected.rows.length || rejected.rows.some(r=>r.rejected_count!=='0')) mismatches.push({entity:'import_batches',legacyId:sourceInstance,fields:['missing_or_rejected_import']});
  return {passed:mismatches.length===0,checkedRows,counts,mismatches,quality:{legacyCounters:'legacy_unknown',permanentTikTokIdentity:'unverified_handle_only'},verifiedAt:now.toISOString()};
}
