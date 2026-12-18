import type {LegacyFence} from '../services/syncStore';
import {SyncError} from '../services/syncTypes';

/** Enabled only for an explicitly configured workspace. Lock order: ownership, then legacy lease. */
export function createLegacyFence(workspaceId: string): LegacyFence {
 return async (query,username,operation)=>{
  const ownership=await query(`SELECT o.writer,o.checkpoint FROM analytics_v2.writer_ownership o
    JOIN analytics_v2.platform_accounts a ON a.workspace_id=o.workspace_id AND a.id=o.account_id
    WHERE a.workspace_id=$1 AND a.platform='tiktok' AND a.current_handle=$2 FOR UPDATE OF o`,[workspaceId,username]);
  const writer=ownership.rows[0]?.writer;
  if (writer==='legacy' && ownership.rows[0]?.checkpoint?.serving?.readOnly!==true || operation==='write' && writer==='paused' && ownership.rows[0]?.checkpoint?.phase==='draining_legacy') return;
  throw new SyncError('WRITER_PAUSED','ช่องนี้หยุดรับงานจาก legacy ระหว่างสลับ writer');
 };
}
