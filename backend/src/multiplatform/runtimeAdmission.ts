import type {DatabaseQuery} from '../config/db';
import {transaction} from './tiktokWriter';
import {SyncError} from '../services/syncTypes';

/** Trusted control plane on a verified pinned connection. No ownership/resume/cutover promotion. */
export async function pauseV2Admission(query: DatabaseQuery, scope: {workspaceId:string;accountId:string;providerId:string}) {
  return transaction(query,async()=>{
    const row=(await query(`SELECT writer,provider,checkpoint FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[scope.workspaceId,scope.accountId])).rows[0];
    if(!row || row.provider!==scope.providerId || row.writer!=='v2' && !(row.writer==='paused' && row.checkpoint?.phase==='draining_v2')) {
      throw new SyncError('WRITER_PAUSED','Writer transition is not owned by this runtime');
    }
    await query(`UPDATE analytics_v2.writer_ownership SET writer='paused',checkpoint=checkpoint||'{"phase":"draining_v2"}'::jsonb WHERE workspace_id=$1 AND account_id=$2`,[scope.workspaceId,scope.accountId]);
    const pending=(await query(`SELECT active_run_id FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND active_run_id IS NOT NULL AND lease_expires_at>clock_timestamp()`,[scope.workspaceId,scope.accountId])).rows.length;
    return {paused:true,drained:pending===0};
  });
}
