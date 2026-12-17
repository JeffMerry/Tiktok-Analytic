import type { DatabaseQuery } from '../config/db';
import { reportingDate } from '../services/reporting';
import type { SyncState } from '../services/syncStore';
import type { PageCheckpoint } from '../services/syncService';
import { LeaseLostError, SyncError, type SyncMode, type SyncSource, type SyncRun, type TikTokUserInfo, type VideoPage, type VideoSnapshot } from '../services/syncTypes';
import { TikTokWriter, type WriterContext } from './tiktokWriter';

const queues = new WeakMap<DatabaseQuery, Promise<unknown>>();
/** Serialize trusted work on one pinned connection, including status reads. This queue grants no target authorization. */
export function onStage<T>(query: DatabaseQuery, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(query) ?? Promise.resolve()).then(work, work);
  queues.set(query, result.catch(() => {}));
  return result;
}
export type V2Binding = {workspaceId:string; accountId?:string; providerId:string; policyVersion:string; accessBasis:string};
export class V2SyncStore {
  private writer: TikTokWriter;
  private contexts = new Map<string, WriterContext>();
  constructor(private query: DatabaseQuery, private binding: V2Binding) { this.writer = new TikTokWriter(query); }
  private context(id:string) { const c=this.contexts.get(id); if (!c) throw new LeaseLostError(); return c; }
  private async account(username:string) {
    const rows=(await this.query(`SELECT id FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND platform='tiktok' AND current_handle=$2${this.binding.accountId?' AND id=$3':''}`,
      this.binding.accountId?[this.binding.workspaceId,username,this.binding.accountId]:[this.binding.workspaceId,username])).rows;
    if (rows.length!==1) throw new Error('Account is not bound to the selected workspace');
    return rows[0].id as string;
  }
  private async state(username:string,accountId:string):Promise<SyncState> {
    const s=(await this.query(`SELECT * FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[this.binding.workspaceId,accountId,this.binding.providerId])).rows[0];
    return {username,active_run_id:s?.active_run_id??null,lease_expires_at:s?.lease_expires_at??null,older_cursor:s?.cursor?.older_cursor??null,older_due_at:s?.cursor?.older_due_at??new Date(0),last_successful_at:s?.last_success_at??null,last_sweep_completed_at:s?.cursor?.last_sweep_completed_at??null,last_daily_sync_date:s?.cursor?.last_daily_sync_date??null};
  }
  async acquire(username:string,source:SyncSource,mode:SyncMode) {
    return onStage(this.query,async()=>{
      const accountId=await this.account(username),state=await this.state(username,accountId);
      let c:WriterContext;
      try { c=await this.writer.acquire({...this.binding,provider:this.binding.providerId,accountId,source,mode:mode==='backfill'?'backfill':mode==='latest'?'refresh':'sync'}); }
      catch(error) { if(error instanceof SyncError&&error.code==='ALREADY_SYNCED_TODAY') return null; throw error; }
      this.contexts.set(c.runId,c);
      return {id:c.runId,state};
    });
  }
  requestStarted(_username:string,id:string) { return onStage(this.query,()=>this.writer.requestStarted(this.context(id))); }
  assertLease(_username:string,id:string) { return onStage(this.query,()=>this.writer.assertLease(this.context(id))); }
  async saveProfile(_username:string,id:string,profile:TikTokUserInfo) {
    await onStage(this.query,()=>this.writer.saveProfile(this.context(id),profile)); return 0;
  }
  async savePageAtomic(_username:string,id:string,_channelId:number,page:VideoPage,checkpoint:PageCheckpoint|undefined,pageKey:string) {
    await onStage(this.query,async()=>{
      const c=this.context(id);
      if (!checkpoint) {
        const state=(await this.query(`SELECT cursor FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[c.workspaceId,c.accountId,this.binding.providerId])).rows[0]?.cursor??{};
        // Latest refreshes must preserve a pending older continuation.
        checkpoint={cursor:state.older_cursor??null,complete:false,cooldownHours:0};
        await this.writer.commitPage(c,page,pageKey,checkpoint,true);
      } else await this.writer.commitPage(c,page,pageKey,checkpoint);
    });
  }
  async saveVideo(_u:string,_id:string,_channelId:number,_video:VideoSnapshot):Promise<void> { throw new Error('V2 requires an atomic page'); }
  async pageSaved(_u:string,_id:string):Promise<void> { throw new Error('V2 requires an atomic page'); }
  cursorSaved(_username:string,id:string,cursor:string|null,complete:boolean,cooldownHours:number) { return onStage(this.query,()=>this.writer.checkpoint(this.context(id),{cursor,complete,cooldownHours})); }
  private async history(username:string,accountId:string):Promise<SyncRun[]> {
    const rows=(await this.query(`SELECT r.*, (SELECT count(*)::int FROM analytics_v2.account_observations a WHERE a.ingestion_run_id=r.id) AS profiles,
      (SELECT count(*)::int FROM analytics_v2.publication_observations p WHERE p.ingestion_run_id=r.id) AS videos,
      s.cursor FROM analytics_v2.ingestion_runs r LEFT JOIN analytics_v2.account_sync_state s ON s.workspace_id=r.workspace_id AND s.account_id=r.account_id AND s.provider=r.provider
      WHERE r.workspace_id=$1 AND r.account_id=$2 AND r.provider=$3 AND r.mode<>'legacy_import' ORDER BY r.started_at DESC,r.id DESC LIMIT 10`,[this.binding.workspaceId,accountId,this.binding.providerId])).rows;
    return rows.map(r=>({id:r.id,username,source:r.source,mode:r.mode==='refresh'?'latest':r.mode==='backfill'?'backfill':'rotating',status:r.status==='success'?'succeeded':r.status==='cancelled'?'failed':r.status,
      report_date:reportingDate(new Date(r.started_at)),started_at:r.started_at,finished_at:r.finished_at,profile_saved:r.profiles>0,videos_processed:r.videos,pages_processed:r.cursor?.run_pages?.[r.id]??0,api_requests:Number(r.request_count),sweep_completed:!!r.cursor?.run_sweeps?.[r.id],error_code:r.error_code,error_message:r.cursor?.run_errors?.[r.id]??(r.error_code? 'งานอัปเดตไม่สำเร็จ':null)}));
  }
  async finish(username:string,id:string,error?:{code:string;message:string}) {
    return onStage(this.query,async()=>{
      const c=this.context(id), before=(await this.history(username,c.accountId)).find(r=>r.id===id)!;
      await this.writer.finish(c,error?(before.profile_saved||before.videos_processed?'partial':'failed'):'success',error?.code??null,error?.message??null);
      const result=(await this.history(username,c.accountId)).find(r=>r.id===id)!;
      this.contexts.delete(id);return {...result,error_message:error?.message??null};
    });
  }
  async status(username:string) {
    return onStage(this.query,async()=>{
      const accountId=await this.account(username),state=await this.state(username,accountId), history=await this.history(username,accountId);
      const running=Boolean(state.active_run_id&&state.lease_expires_at&&new Date(state.lease_expires_at).getTime()>Date.now());
      return {state,running,history:history.map(r=>r.status==='running'&&(!running||r.id!==state.active_run_id)?{...r,status:r.profile_saved||r.videos_processed?'partial' as const:'failed' as const,error_code:'INTERRUPTED'}:r)};
    });
  }
}
