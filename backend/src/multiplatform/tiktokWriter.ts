import { randomUUID } from 'crypto';
import { reportingDate } from '../services/reporting';
import type { DatabaseQuery } from '../config/db';
import { LeaseLostError, SyncBusyError, SyncError, type TikTokUserInfo, type VideoSnapshot } from '../services/syncTypes';
import {safeRunError,safeRunCode} from '../ops/runProgress';

export type WriterContext = { workspaceId: string; accountId: string; runId: string; leaseToken: string };
export type AcquireOptions = { workspaceId: string; accountId: string; provider: string; policyVersion: string; accessBasis: string; source?: string; mode?: 'sync'|'refresh'|'backfill' };
/** query must be a pinned, exclusively used connection, never pool.query. */
export async function transaction<T>(query: DatabaseQuery, work: () => Promise<T>): Promise<T> {
  await query('BEGIN');
  try { const result = await work(); await query('COMMIT'); return result; }
  catch (error) { await query('ROLLBACK'); throw error; }
}
export class TikTokWriter {
  constructor(private query: DatabaseQuery) {}
  private expiry(run:any,fetched:Date) {
    const deadline=Math.min(run.retention_days?fetched.getTime()+run.retention_days*86400000:Infinity,run.policy_expires_at?new Date(run.policy_expires_at).getTime():Infinity);
    return Number.isFinite(deadline)?new Date(deadline):null;
  }
  private async guard(c: WriterContext) {
    const r = await this.query(`SELECT r.*,a.creator_id,p.retention_days,p.expires_at AS policy_expires_at,s.cursor AS checkpoint_cursor FROM analytics_v2.writer_ownership o
      JOIN analytics_v2.ingestion_runs r ON r.id=$3 AND r.workspace_id=o.workspace_id AND r.account_id=o.account_id
      JOIN analytics_v2.platform_accounts a ON a.id=o.account_id AND a.workspace_id=o.workspace_id AND a.platform='tiktok'
      JOIN analytics_v2.source_policy_versions p ON p.id=r.policy_version AND p.allowed_operations ? 'sync' AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp())
      JOIN analytics_v2.account_sync_state s ON s.workspace_id=o.workspace_id AND s.account_id=o.account_id AND s.provider=r.provider
      WHERE o.workspace_id=$1 AND o.account_id=$2 AND (o.writer='v2' OR o.writer='paused' AND o.checkpoint->>'phase'='draining_v2') AND o.lease_token=$4
      AND o.lease_expires_at>clock_timestamp() AND o.provider=r.provider AND r.status='running'
      AND s.active_run_id=r.id AND s.lease_token=$4 AND s.lease_expires_at>clock_timestamp() FOR UPDATE OF o,s,r`,
      [c.workspaceId,c.accountId,c.runId,c.leaseToken]);
    if (!r.rows[0]) throw new LeaseLostError();
    return r.rows[0];
  }
  async assertLease(c: WriterContext) {
    await transaction(this.query, async () => {await this.guard(c);});
  }
  async acquire(o: AcquireOptions): Promise<WriterContext> {
    return transaction(this.query, async () => {
      const policy = await this.query(`SELECT id,retention_days,expires_at AS policy_expires_at FROM analytics_v2.source_policy_versions WHERE id=$1 AND provider=$2 AND access_basis=$3 AND allowed_operations ? 'sync' AND effective_at<=now() AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[o.policyVersion,o.provider,o.accessBasis]);
      if (!policy.rows.length) throw new Error('Policy does not allow sync');
      const ownership = (await this.query(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[o.workspaceId,o.accountId])).rows[0];
      if (ownership?.provider && ownership.provider!==o.provider) throw new SyncError('PROVIDER_MISMATCH','Provider does not match account writer ownership');
      if (!ownership || ownership.writer!=='v2' || ownership.lease_expires_at && new Date(ownership.lease_expires_at)>new Date()) throw new SyncBusyError();
      if (o.source==='cron'||o.source==='scheduler') {
        const daily=(await this.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[o.workspaceId,o.accountId,o.provider])).rows[0]?.cursor?.last_daily_sync_date;
        if (daily===reportingDate()) throw new SyncError('ALREADY_SYNCED_TODAY','Already synced today');
      }
      await this.query(`UPDATE analytics_v2.ingestion_runs r SET status=CASE WHEN EXISTS(SELECT 1 FROM analytics_v2.account_observations a WHERE a.ingestion_run_id=r.id) OR EXISTS(SELECT 1 FROM analytics_v2.publication_observations p WHERE p.ingestion_run_id=r.id) THEN 'partial' ELSE 'failed' END,error_code='INTERRUPTED',finished_at=clock_timestamp() WHERE workspace_id=$1 AND account_id=$2 AND status='running'`,[o.workspaceId,o.accountId]);
      const c = {workspaceId:o.workspaceId,accountId:o.accountId,runId:randomUUID(),leaseToken:randomUUID()};
      await this.query(`INSERT INTO analytics_v2.ingestion_runs(id,workspace_id,account_id,provider,source,mode,policy_version,access_basis,pages_processed,sweep_completed,profile_saved,videos_processed,audit_expires_at) VALUES($1,$2,$3,$4,$7,$8,$5,$6,0,false,false,0,$9)`,[c.runId,c.workspaceId,c.accountId,o.provider,o.policyVersion,o.accessBasis,o.source ?? 'fixture',o.mode ?? 'sync',this.expiry(policy.rows[0],new Date())]);
      await this.query(`UPDATE analytics_v2.writer_ownership SET provider=$3,lease_token=$4,lease_expires_at=now()+interval '5 minutes' WHERE workspace_id=$1 AND account_id=$2`,[c.workspaceId,c.accountId,o.provider,c.leaseToken]);
      await this.query(`INSERT INTO analytics_v2.account_sync_state(workspace_id,account_id,provider,active_run_id,lease_token,lease_expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes') ON CONFLICT(workspace_id,account_id,provider) DO UPDATE SET active_run_id=$4,lease_token=$5,lease_expires_at=now()+interval '5 minutes'`,[c.workspaceId,c.accountId,o.provider,c.runId,c.leaseToken]);
      const saved=(await this.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[c.workspaceId,c.accountId,o.provider])).rows[0].cursor;
      const keep=new Set((await this.query(`SELECT id FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2 AND provider=$3 ORDER BY started_at DESC,id DESC LIMIT 10`,[c.workspaceId,c.accountId,o.provider])).rows.map(r=>r.id));
      for (const field of ['run_pages','run_sweeps','run_errors']) saved[field]=Object.fromEntries(Object.entries(saved[field]??{}).filter(([id])=>keep.has(id)));
      await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=$4::jsonb WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[c.workspaceId,c.accountId,o.provider,JSON.stringify(saved)]);
      return c;
    });
  }
  async requestStarted(c: WriterContext) {
    return transaction(this.query,async()=>{
      await this.guard(c);
      await this.query(`UPDATE analytics_v2.ingestion_runs SET request_count=request_count+1 WHERE id=$1`,[c.runId]);
      await this.query(`UPDATE analytics_v2.writer_ownership SET lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE workspace_id=$1 AND account_id=$2`,[c.workspaceId,c.accountId]);
      await this.query(`UPDATE analytics_v2.account_sync_state SET lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$3`,[c.workspaceId,c.accountId,c.runId]);
    });
  }
  async checkpoint(c: WriterContext, checkpoint: {cursor:string|null;complete:boolean;cooldownHours:number}) {
    return transaction(this.query,async()=>{
      await this.guard(c);
      await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=cursor || $4::jsonb WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$3`,[c.workspaceId,c.accountId,c.runId,JSON.stringify({older_cursor:checkpoint.cursor,older_due_at:new Date(Date.now()+(checkpoint.complete?checkpoint.cooldownHours*3600000:0)).toISOString(),sweep_completed:checkpoint.complete})]);
      if(checkpoint.complete) await this.query('UPDATE analytics_v2.ingestion_runs SET sweep_completed=true WHERE id=$1',[c.runId]);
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
      const fetched=new Date(); const expires=this.expiry(run,fetched);
      [profile.followers,profile.likes,profile.videoCount].forEach(v=>this.counter(v));
      await this.query(`UPDATE analytics_v2.platform_accounts SET display_name=$3,avatar_url=$4,is_verified=$5,metadata_fetched_at=$6,metadata_expires_at=$7,source_provider=$8,access_basis=$9,policy_version=$10 WHERE workspace_id=$1 AND id=$2`,[c.workspaceId,c.accountId,profile.displayName,profile.avatarUrl,profile.isVerified,fetched,expires,run.provider,run.access_basis,run.policy_version]);
      await this.query(`INSERT INTO analytics_v2.account_observations(workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,observation_time_basis,source_provider,access_basis,policy_version,metric_status,audience_kind,audience_count,likes_count,publications_count,expires_at)
      VALUES($1,$2,$3,'${run.mode}','profile',$4,$4,($4::timestamptz AT TIME ZONE 'Asia/Bangkok')::date,'fetched_at',$5,$6,$7,'{"audience_count":"exact","views_count":"unsupported","likes_count":"exact","publications_count":"exact"}','followers',$8,$9,$10,$11) ON CONFLICT DO NOTHING`,[c.workspaceId,c.accountId,c.runId,fetched,run.provider,run.access_basis,run.policy_version,profile.followers,profile.likes,profile.videoCount,expires]);
      await this.query('UPDATE analytics_v2.ingestion_runs SET profile_saved=true WHERE id=$1',[c.runId]);
    });
  }
  private async publication(c: WriterContext, run: any, video: VideoSnapshot, key: string, fetched=new Date()) {
    if ((await this.query(`SELECT o.id FROM analytics_v2.publication_observations o JOIN analytics_v2.publications p ON p.id=o.publication_id
      WHERE o.workspace_id=$1 AND o.account_id=$2 AND o.ingestion_run_id=$3 AND o.observation_key=$4 AND p.external_publication_id=$5`,[c.workspaceId,c.accountId,c.runId,key,video.videoId])).rows.length) return;
    [video.views,video.likes,video.comments,video.shares,video.favorites,video.duration].forEach(v=>this.counter(v));
    const duration=(BigInt(video.duration)*1000n).toString();
    const expires=this.expiry(run,fetched);
    const p = (await this.query(`INSERT INTO analytics_v2.publications(workspace_id,creator_id,account_id,platform,external_publication_id,description,published_at,duration_ms,thumbnail_url,source_provider,access_basis,policy_version,metadata_fetched_at,metadata_expires_at)
      VALUES($1,$2,$3,'tiktok',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(workspace_id,platform,external_publication_id) DO UPDATE SET description=EXCLUDED.description,published_at=EXCLUDED.published_at,duration_ms=EXCLUDED.duration_ms,thumbnail_url=EXCLUDED.thumbnail_url,source_provider=EXCLUDED.source_provider,access_basis=EXCLUDED.access_basis,policy_version=EXCLUDED.policy_version,metadata_fetched_at=EXCLUDED.metadata_fetched_at,metadata_expires_at=EXCLUDED.metadata_expires_at WHERE publications.account_id=EXCLUDED.account_id RETURNING id`,[c.workspaceId,run.creator_id,c.accountId,video.videoId,video.caption,video.postedAt,duration,video.coverUrl,run.provider,run.access_basis,run.policy_version,fetched,expires])).rows[0];
    if (!p) throw new Error('Publication belongs to another account');
    await this.query(`INSERT INTO analytics_v2.publication_observations(workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,record_date,observation_time_basis,source_provider,access_basis,policy_version,metric_status,views_count,likes_count,comments_count,shares_count,saves_count,expires_at)
      VALUES($1,$2,$3,$4,'${run.mode}',$5,$6,$6,($6::timestamptz AT TIME ZONE 'Asia/Bangkok')::date,'fetched_at',$7,$8,$9,'{"views_count":"exact","likes_count":"exact","comments_count":"exact","shares_count":"exact","saves_count":"exact"}',$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING`,[c.workspaceId,c.accountId,p.id,c.runId,key,fetched,run.provider,run.access_basis,run.policy_version,video.views,video.likes,video.comments,video.shares,video.favorites,expires]);
    await this.query('UPDATE analytics_v2.ingestion_runs SET videos_processed=videos_processed+1 WHERE id=$1',[c.runId]);
  }
  async savePublication(c: WriterContext, video: VideoSnapshot, observationKey: string) {
    return transaction(this.query, async () => this.publication(c,await this.guard(c),video,observationKey));
  }
  async commitPage(c: WriterContext, page: {videos: VideoSnapshot[]; nextCursor: string|null}, pageKey: string, checkpoint?: {cursor: string|null; complete: boolean; cooldownHours: number}, preserveDue = false) {
    return transaction(this.query, async () => {
      const run=await this.guard(c); const fetched=new Date();
      if (typeof pageKey!=='string' || !pageKey || pageKey.length>128) throw new Error('Invalid page key');
      const previous=run.checkpoint_cursor;
      const committed: string[] = previous.committed_run_id===c.runId && Array.isArray(previous.committed_page_keys) ? previous.committed_page_keys : [];
      if (committed.includes(pageKey)) return;
      if (committed.length>=1000) throw new Error('Page checkpoint limit exceeded');
      for (const video of page.videos) await this.publication(c,run,video,pageKey+':'+video.videoId,fetched);
      await this.query('UPDATE analytics_v2.ingestion_runs SET pages_processed=pages_processed+1,sweep_completed=sweep_completed OR $2 WHERE id=$1',[c.runId,checkpoint?.complete??false]);
      await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=$4::jsonb WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$3`,[c.workspaceId,c.accountId,c.runId,JSON.stringify({...previous,...(checkpoint ? {older_cursor:checkpoint.cursor,older_due_at:preserveDue?previous.older_due_at:new Date(Date.now()+(checkpoint.complete?checkpoint.cooldownHours*3600000:0)).toISOString(),sweep_completed:checkpoint.complete || previous.sweep_completed} : {older_cursor:page.nextCursor}),run_pages:{...previous.run_pages,[c.runId]:(previous.run_pages?.[c.runId]??0)+1},run_sweeps:{...previous.run_sweeps,[c.runId]:checkpoint?.complete||previous.run_sweeps?.[c.runId]||false},committed_run_id:c.runId,committed_page_keys:[...committed,pageKey]})]);
    });
  }
  async finish(c: WriterContext, status: 'success'|'partial'|'failed', errorCode: string|null=null, errorMessage: string|null=null) {
    errorCode=safeRunCode(errorCode);
    return transaction(this.query,async()=>{
      const run=await this.guard(c);
      if (status==='success'&&(run.source==='cron'||run.source==='scheduler')) await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=cursor || jsonb_build_object('last_daily_sync_date',$3::text) WHERE workspace_id=$1 AND account_id=$2 AND provider=$4`,[c.workspaceId,c.accountId,reportingDate(),run.provider]);
      await this.query('UPDATE analytics_v2.ingestion_runs SET error_message_safe=$2 WHERE id=$1',[c.runId,safeRunError(errorCode)]);
      await this.query(`UPDATE analytics_v2.ingestion_runs SET status=$2,error_code=$3,finished_at=now(),succeeded_count=(SELECT count(*) FROM analytics_v2.publication_observations WHERE ingestion_run_id=$1) WHERE id=$1`,[c.runId,status,errorCode]);
      await this.query(`UPDATE analytics_v2.writer_ownership SET lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[c.workspaceId,c.accountId]);
      await this.query(`UPDATE analytics_v2.account_sync_state SET cursor=CASE WHEN $3='success' AND (cursor->'run_sweeps'->>($4::uuid)::text)::boolean THEN cursor || jsonb_build_object('last_sweep_completed_at',now()) ELSE cursor END,active_run_id=NULL,lease_token=NULL,lease_expires_at=NULL,last_success_at=CASE WHEN $3='success' THEN now() ELSE last_success_at END WHERE workspace_id=$1 AND account_id=$2 AND active_run_id=$4`,[c.workspaceId,c.accountId,status,c.runId]);
    });
  }
}
