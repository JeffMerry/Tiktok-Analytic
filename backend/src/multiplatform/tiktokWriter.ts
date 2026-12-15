import { randomUUID } from 'crypto';
import type { DatabaseQuery } from '../config/db';
import { LeaseLostError, SyncBusyError, type TikTokUserInfo, type VideoSnapshot } from '../services/syncTypes';

export type WriterContext = { workspaceId: string; accountId: string; runId: string; leaseToken: string };
export type AcquireOptions = { workspaceId: string; accountId: string; provider: string; policyVersion: string; accessBasis: string };
/** query must be a pinned, exclusively used connection, never pool.query. Staging API only. */
export async function transaction<T>(query: DatabaseQuery, work: () => Promise<T>): Promise<T> {
  await query('BEGIN');
  try { const result = await work(); await query('COMMIT'); return result; }
  catch (error) { await query('ROLLBACK'); throw error; }
}
export class TikTokWriter {
  constructor(private query: DatabaseQuery) {}
  private async guard(c: WriterContext) {
    const r = await this.query(`SELECT r.*,a.creator_id,p.retention_days,s.cursor AS checkpoint_cursor FROM analytics_v2.writer_ownership o
      JOIN analytics_v2.ingestion_runs r ON r.id=$3 AND r.workspace_id=o.workspace_id AND r.account_id=o.account_id
      JOIN analytics_v2.platform_accounts a ON a.id=o.account_id AND a.workspace_id=o.workspace_id AND a.platform='tiktok'
      JOIN analytics_v2.source_policy_versions p ON p.id=r.policy_version AND p.allowed_operations ? 'sync'
      JOIN analytics_v2.account_sync_state s ON s.workspace_id=o.workspace_id AND s.account_id=o.account_id AND s.provider=r.provider
      WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.writer='v2' AND o.lease_token=$4
      AND o.lease_expires_at>clock_timestamp() AND o.provider=r.provider AND r.status='running'
      AND s.active_run_id=r.id AND s.lease_token=$4 AND s.lease_expires_at>clock_timestamp() FOR UPDATE OF o,s,r`,
      [c.workspaceId,c.accountId,c.runId,c.leaseToken]);
    if (!r.rows[0]) throw new LeaseLostError();
    return r.rows[0];
  }
  async acquire(o: AcquireOptions): Promise<WriterContext> {
    return transaction(this.query, async () => {
      const policy = await this.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE id=$1 AND provider=$2 AND access_basis=$3 AND allowed_operations ? 'sync' AND effective_at<=now()`,[o.policyVersion,o.provider,o.accessBasis]);
      if (!policy.rows.length) throw new Error('Policy does not allow sync');
      const ownership = (await this.query(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[o.workspaceId,o.accountId])).rows[0];
      if (!ownership || ownership.writer!=='v2' || ownership.lease_expires_at && new Date(ownership.lease_expires_at)>new Date()) throw new SyncBusyError();
      const c = {workspaceId:o.workspaceId,accountId:o.accountId,runId:randomUUID(),leaseToken:randomUUID()};
      await this.query(`INSERT INTO analytics_v2.ingestion_runs(id,workspace_id,account_id,provider,source,mode,policy_version,access_basis) VALUES($1,$2,$3,$4,'fixture','sync',$5,$6)`,[c.runId,c.workspaceId,c.accountId,o.provider,o.policyVersion,o.accessBasis]);
      await this.query(`UPDATE analytics_v2.writer_ownership SET provider=$3,lease_token=$4,lease_expires_at=now()+interval '5 minutes' WHERE workspace_id=$1 AND account_id=$2`,[c.workspaceId,c.accountId,o.provider,c.leaseToken]);
      await this.query(`INSERT INTO analytics_v2.account_sync_state(workspace_id,account_id,provider,active_run_id,lease_token,lease_expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes') ON CONFLICT(workspace_id,account_id,provider) DO UPDATE SET active_run_id=$4,lease_token=$5,lease_expires_at=now()+interval '5 minutes'`,[c.workspaceId,c.accountId,o.provider,c.runId,c.leaseToken]);
      return c;
    });
  }
  private counter(value: number) {
    if (!Number.isSafeInteger(value) || value<0) throw new Error('Counter must be a nonnegative safe integer');
    return value;
  }
  async saveProfile(c: WriterContext, profile: TikTokUserInfo) {
    return transaction(this.query, async () => {
      const run = await this.guard(c);
      if ((await this.query(`SELECT id FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2 AND ingestion_run_id=$3 AND observation_key='profile'`,[c.workspaceId,c.accountId,c.runId])).rows.length) return;
      const fetched=new Date(); const expires=run.retention_days?new Date(fetched.getTime()+run.retention_days*86400000):null;
      [profile.followers,profile.likes,profile.videoCount].forEach(v=>this.counter(v));
      await this.query(`UPDATE analytics_v2.platform_accounts SET display_name=$3,avatar_url=$4,is_verified=$5,metadata_fetched_at=$6,metadata_expires_at=$7,source_provider=$8,access_basis=$9,policy_version=$10 WHERE workspace_id=$1 AND id=$2`,[c.workspaceId,c.accountId,profile.displayName,profile.avatarUrl,profile.isVerified,fetched,expires,run.provider,run.access_basis,run.policy_version]);
      await this.query(`INSERT INTO analytics_v2.account_observations(workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,observation_time_basis,source_provider,access_basis,policy_version,metric_status,audience_kind,audience_count,likes_count,publications_count,expires_at)
      VALUES($1,$2,$3,'sync','profile',$4,$4,($4::timestamptz AT TIME ZONE 'Asia/Bangkok')::date,'fetched_at',$5,$6,$7,'{"audience_count":"exact","views_count":"unsupported","likes_count":"exact","publications_count":"exact"}','followers',$8,$9,$10,$11) ON CONFLICT DO NOTHING`,[c.workspaceId,c.accountId,c.runId,fetched,run.provider,run.access_basis,run.policy_version,profile.followers,profile.likes,profile.videoCount,expires]);
    });
  }
  private async publication(c: WriterContext, run: any, video: VideoSnapshot, key: string, fetched=new Date()) {
    if ((await this.query(`SELECT o.id FROM analytics_v2.publication_observations o JOIN analytics_v2.publications p ON p.id=o.publication_id
      WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.ingestion_run_id=$3 AND o.observation_key=$4 AND p.external_publication_id=$5`,[c.workspaceId,c.accountId,c.runId,key,video.videoId])).rows.length) return;
    [video.views,video.likes,video.comments,video.shares,video.favorites,video.duration].forEach(v=>this.counter(v));
    const duration=(BigInt(video.duration)*1000n).toString();
    const expires=run.retention_days?new Date(fetched.getTime()+run.retention_days*86400000):null;
    const p = (await this.query(`INSERT INTO analytics_v2.publications(workspace_id,creator_id,account_id,platform,external_publication_id,description,published_at,duration_ms,thumbnail_url,source_provider,access_basis,policy_version,metadata_fetched_at,metadata_expires_at)
      VALUES($1,$2,$3,'tiktok',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(workspace_id,platform,external_publication_id) DO UPDATE SET description=EXCLUDED.description,published_at=EXCLUDED.published_at,duration_ms=EXCLUDED.duration_ms,thumbnail_url=EXCLUDED.thumbnail_url,source_provider=EXCLUDED.source_provider,access_basis=EXCLUDED.access_basis,policy_version=EXCLUDED.policy_version,metadata_fetched_at=EXCLUDED.metadata_fetched_at,metadata_expires_at=EXCLUDED.metadata_expires_at WHERE publications.account_id=EXCLUDED.account_id RETURNING id`,[c.workspaceId,run.creator_id,c.accountId,video.videoId,video.caption,video.postedAt,duration,video.coverUrl,run.provider,run.access_basis,run.policy_version,fetched,expires])).rows[0];
    if (!p) throw new Error('Publication belongs to another account');
    await this.query(`INSERT INTO analytics_v2.publication_observations(workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,observation_time_basis,source_provider,access_basis,policy_version,metric_status,views_count,likes_count,comments_count,shares_count,saves_count,expires_at)
      VALUES($1,$2,$3,$4,'sync',$5,$6,$6,($6::timestamptz AT TIME ZONE 'Asia/Bangkok')::date,'fetched_at',$7,$8,$9,'{"views_count":"exact","likes_count":"exact","comments_count":"exact","shares_count":"exact","saves_count":"exact"}',$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING`,[c.workspaceId,c.accountId,p.id,c.runId,key,fetched,run.provider,run.access_basis,run.policy_version,video.views,video.likes,video.comments,video.shares,video.favorites,expires]);
  }
  async savePublication(c: WriterContext, video: VideoSnapshot, observationKey: string) {
    return transaction(this.query, async () => this.publication(c,await this.guard(c),video,observationKey));
  }
  async commitPage(c: WriterContext, page: {videos: VideoSnapshot[]; nextCursor: string|null}, pageKey: string) {
    return transaction(this.query, async () => {
      const run=await this.guard(c); const fetched=new Date();
      if (typeof pageKey!=='string' || !pageKey || pageKey.length>128) throw new Error('Invalid page key');
      const previous=run.checkpoint_cursor;
      const committed: string[] = previous.committed_run_id===c.runId && Array.isArray(previous.committed_page_keys) ? previous.committed_page_keys : [];
      if (committed.includes(pageKey)) return;
      if (committed.length>=1000) throw new Error('Page checkpoint limit exceeded');
      for (const video of page.videos) await this.publication(c,run,video,pageKey+':'+video.videoId,fetched);
      await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=$4::jsonb WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$3`,[c.workspaceId,c.accountId,c.runId,JSON.stringify({older_cursor:page.nextCursor,committed_run_id:c.runId,committed_page_keys:[...committed,pageKey]})]);
    });
  }
  async finish(c: WriterContext, status: 'success'|'partial'|'failed', errorCode: string|null=null) {
    return transaction(this.query,async()=>{
      await this.guard(c);
      await this.query(`UPDATE analytics_v2.ingestion_runs SET status=$2,error_code=$3,finished_at=now() WHERE id=$1`,[c.runId,status,errorCode]);
      await this.query(`UPDATE analytics_v2.writer_ownership SET lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[c.workspaceId,c.accountId]);
      await this.query(`UPDATE analytics_v2.account_sync_state SET active_run_id=NULL,lease_token=NULL,lease_expires_at=NULL,last_success_at=CASE WHEN $3='success' THEN now() ELSE last_success_at END WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$4`,[c.workspaceId,c.accountId,status,c.runId]);
    });
  }
}
