import type { DatabaseQuery } from '../config/db';
import {purgeRetentionBatch} from '../ops/retentionWorker';
export type Inventory = { tables: { name: string; rows: number; fingerprint: string }[] };
export const backupSchemas = ['public', 'analytics_v2'] as const;
export const quoteIdentifier = (value: string) => '"' + value.replace(/"/g, '""') + '"';
export function tableIdentity(name: string): string {
  const parts = name.split('.');
  if (parts.length === 1) return 'public.' + name;
  if (parts.length !== 2 || !backupSchemas.includes(parts[0] as typeof backupSchemas[number])) throw new Error('Unsupported backup table identity');
  return name;
}
export function tableSql(name: string): string { return tableIdentity(name).split('.').map(quoteIdentifier).join('.'); }
export async function inventory(query: DatabaseQuery): Promise<Inventory> {
  await query("SET TIME ZONE 'UTC'");
  const tables = await query<{ schema: string; name: string }>(`SELECT schemaname AS schema, tablename AS name FROM pg_tables WHERE schemaname IN ('public','analytics_v2') ORDER BY schemaname,tablename`);
  const result: Inventory = { tables: [] };
  for (const table of tables.rows) {
    const stats = await query<{ rows: string; fingerprint: string }>(`SELECT COUNT(*)::text AS rows, md5(COALESCE(string_agg(md5(row_to_json(t)::text),'' ORDER BY row_to_json(t)::text COLLATE "C"),'')) AS fingerprint FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} t`);
    result.tables.push({name: table.schema+'.'+table.name, rows: Number(stats.rows[0].rows), fingerprint: stats.rows[0].fingerprint});
  }
  return result;
}
export function verifyInventory(expected: Inventory, actual: Inventory, strict = false) {
  if (strict && expected.tables.length !== actual.tables.length) throw new Error('Unexpected restored table inventory');
  const seen = new Set<string>();
  for (const table of expected.tables) {
    const identity = tableIdentity(table.name);
    if (seen.has(identity)) throw new Error('Duplicate backup table identity');
    seen.add(identity);
    const restored = actual.tables.find(candidate => tableIdentity(candidate.name) === identity);
    if (!restored || table.rows !== restored.rows || table.fingerprint !== restored.fingerprint) throw new Error(`Data verification failed: ${identity}`);
  }
}
/** Pinned connection required. Run after exact restore verification and before enabling readers. */
export async function purgeExpiredRestoredData(query: DatabaseQuery, now = new Date()) {
  const upgraded=(await query("SELECT to_regclass('analytics_v2.retention_checkpoints') AS ready")).rows[0]?.ready;
  if(upgraded){
    for(let batch=0;batch<1000;batch++){
      const result=await purgeRetentionBatch(query,{now,limit:1000});
      if(!result.morePossible)return;
    }
    throw new Error('RESTORE_RETENTION_INCOMPLETE');
  }
  await query('BEGIN');
  try {
    for (const [table, entity] of [['account_observations','channel_daily_stats'],['publication_observations','video_stats']]) {
      await query(`DELETE FROM analytics_v2.legacy_mappings m USING analytics_v2.${table} o WHERE m.entity=$1 AND m.workspace_id=o.workspace_id AND m.target_id=o.id AND o.expires_at<=$2`, [entity, now]);
      await query(`DELETE FROM analytics_v2.${table} WHERE expires_at<=$1`, [now]);
    }
    // Expired publication metadata includes API identity and any matching edges.
    await query(`DELETE FROM analytics_v2.legacy_mappings m USING analytics_v2.publication_observations o, analytics_v2.publications p WHERE m.entity='video_stats' AND m.workspace_id=o.workspace_id AND m.target_id=o.id AND o.workspace_id=p.workspace_id AND o.publication_id=p.id AND p.metadata_expires_at<=$1`, [now]);
    await query(`DELETE FROM analytics_v2.publication_observations o USING analytics_v2.publications p WHERE o.workspace_id=p.workspace_id AND o.publication_id=p.id AND p.metadata_expires_at<=$1`, [now]);
    await query(`DELETE FROM analytics_v2.content_group_items i USING analytics_v2.publications p WHERE i.workspace_id=p.workspace_id AND i.publication_id=p.id AND p.metadata_expires_at<=$1`, [now]);
    await query(`DELETE FROM analytics_v2.legacy_mappings m USING analytics_v2.publications p WHERE m.entity='videos' AND m.workspace_id=p.workspace_id AND m.target_id=p.id AND p.metadata_expires_at<=$1`, [now]);
    await query(`DELETE FROM analytics_v2.publications WHERE metadata_expires_at<=$1`, [now]);
    // Keep account UUIDs and operator configuration while clearing provider cache.
    await query(`UPDATE analytics_v2.platform_accounts SET external_account_id=NULL,current_handle=NULL,identity_status='handle_only',display_name=NULL,avatar_url=NULL,is_verified=NULL,legacy_metadata='{}' WHERE metadata_expires_at<=$1`, [now]);
    await query('COMMIT');
  } catch (error) { await query('ROLLBACK'); throw error; }
}
