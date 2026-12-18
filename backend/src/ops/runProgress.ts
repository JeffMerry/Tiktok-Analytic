import type {DatabaseQuery} from '../config/db';
const codes=new Set(['HTTP_429','STORAGE_ERROR','LEASE_LOST','INTERRUPTED','SYNC_FAILED','QUOTA_EXHAUSTED','BUDGET_SCOPE_MISMATCH','UPSTREAM_UNAVAILABLE','UPSTREAM_RATE_LIMIT','UPSTREAM_REJECTED','PROVIDER_ACCOUNT_MISMATCH','PROVIDER_MISMATCH','REQUEST_BUDGET_EXCEEDED','ALREADY_SYNCED_TODAY','EMPTY_VIDEO_RESPONSE','INVALID_PAGINATION','USERNAME_CHANGED','INVALID_UPSTREAM_DATA','WRITER_PAUSED','SYNC_BUSY']);
export const safeRunCode=(code:string|null)=>code===null?null:codes.has(code)?code:'SYNC_FAILED';
export function safeRunError(code:string|null):string|null {
 return code ? 'Sync failed; inspect the error code' : null;
}
export async function readRunProgress(query:DatabaseQuery,scope:{workspaceId:string;accountId:string},runId:string){
 const row=(await query(`SELECT id,status,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN NULL ELSE pages_processed END AS pages_processed,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN NULL ELSE sweep_completed END AS sweep_completed,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN NULL ELSE profile_saved END AS profile_saved,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN NULL ELSE videos_processed::text END AS videos_processed,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN 'EVIDENCE_EXPIRED' ELSE error_code END AS error_code,
 CASE WHEN audit_expires_at<=clock_timestamp() THEN NULL ELSE error_message_safe END AS error_message_safe,request_count::text,quota_units::text
 FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2 AND id=$3`,[scope.workspaceId,scope.accountId,runId])).rows[0];
 return row??null;
}
