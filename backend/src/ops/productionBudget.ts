import type {Database} from '../config/db';
import {SyncError} from '../services/syncTypes';
import type {RequestReservation} from './productionRuntime';
export function retryAfter(value:unknown,now:Date):Date|null {
 if(typeof value!=='string'||value.length>128)return null;
 const milliseconds=/^\d{1,9}$/.test(value)?now.getTime()+Number(value)*1000:Date.parse(value);
 return Number.isFinite(milliseconds)&&milliseconds>now.getTime()?new Date(milliseconds):null;
}
/** One approved subscription bucket shared across instances/workspaces. No refund for uncertain dispatches. */
export class ProductionBudget {
 constructor(private database:Database,readonly budgetId:string){}
 async reserve(request:RequestReservation,endpoint:'/user/info'|'/user/posts') {
  return this.database.transaction(async query=>{
   const bucket=(await query(`SELECT * FROM analytics_v2.provider_budgets WHERE id=$1 FOR UPDATE`,[this.budgetId])).rows[0];
   const now=new Date((await query('SELECT clock_timestamp() AS db_now')).rows[0].db_now).getTime();
   if(!bucket||bucket.provider!==request.providerId||bucket.status!=='approved'||!Number.isFinite(now)
    ||![bucket.window_start,bucket.window_end,bucket.approved_until,bucket.audit_expires_at].every(value=>Number.isFinite(new Date(value).getTime()))
    ||new Date(bucket.window_start).getTime()>now||new Date(bucket.window_end).getTime()<=now||new Date(bucket.approved_until).getTime()<=now
    ||bucket.blocked_until&&new Date(bucket.blocked_until).getTime()>now
    ||bucket.request_limit===null||bucket.remaining===null||bucket.used>=bucket.request_limit||bucket.remaining<1)throw new SyncError('QUOTA_EXHAUSTED','Shared request budget unavailable');
   const run=(await query(`SELECT id FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND provider=$4 AND status='running'`,[request.workspaceId,request.accountId,request.runId,request.providerId])).rows[0];
   if(!run)throw new SyncError('BUDGET_SCOPE_MISMATCH','Request is outside the approved run');
   await query('UPDATE analytics_v2.provider_budgets SET used=used+1,remaining=remaining-1 WHERE id=$1',[this.budgetId]);
   await query('UPDATE analytics_v2.ingestion_runs SET quota_units=COALESCE(quota_units,0)+1 WHERE id=$1',[request.runId]);
   const reserved=(await query(`INSERT INTO analytics_v2.request_reservations(budget_id,workspace_id,account_id,run_id,endpoint,expires_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[this.budgetId,request.workspaceId,request.accountId,request.runId,endpoint,bucket.audit_expires_at])).rows[0];
   return String(reserved.id);
  });
 }
 async authorize(id:string){
  return this.database.transaction(async query=>{
   const bucket=(await query('SELECT * FROM analytics_v2.provider_budgets WHERE id=$1 FOR UPDATE',[this.budgetId])).rows[0];
   const now=new Date((await query('SELECT clock_timestamp() AS db_now')).rows[0].db_now).getTime();
   const reservation=(await query(`SELECT status FROM analytics_v2.request_reservations WHERE id=$1 AND budget_id=$2`,[id,this.budgetId])).rows[0];
   const deadline=bucket?Math.min(new Date(bucket.window_end).getTime(),new Date(bucket.approved_until).getTime()):NaN;
   if(!bucket||bucket.status!=='approved'||!reservation||reservation.status!=='reserved'||!Number.isFinite(deadline)||now>=deadline||bucket.blocked_until&&new Date(bucket.blocked_until).getTime()>now)throw new SyncError('QUOTA_EXHAUSTED','Shared request budget unavailable');
   return deadline;
  });
 }
 async complete(id:string,status:number|null,headers:Record<string,unknown>={}) {
  await this.database.transaction(async query=>{
   const bucket=(await query('SELECT * FROM analytics_v2.provider_budgets WHERE id=$1 FOR UPDATE',[this.budgetId])).rows[0];
   if(!bucket)throw new SyncError('BUDGET_SCOPE_MISMATCH','Budget missing');
   const reservation=(await query(`SELECT status FROM analytics_v2.request_reservations WHERE id=$1 AND budget_id=$2 FOR UPDATE`,[id,this.budgetId])).rows[0];
   if(!reservation||reservation.status!=='reserved')throw new SyncError('BUDGET_SCOPE_MISMATCH','Reservation is not pending');
   await query(`UPDATE analytics_v2.request_reservations SET status=$3,http_status=$4 WHERE id=$1 AND budget_id=$2`,[id,this.budgetId,status===null?'unknown':status>=200&&status<300?'succeeded':'failed',status]);
   if(status===429){
    const value=Object.entries(headers).find(([key])=>key.toLowerCase()==='retry-after')?.[1];
    const now=(await query('SELECT clock_timestamp() AS db_now')).rows[0].db_now;
    const blocked=retryAfter(value,new Date(now))??new Date(bucket.window_end);
    await query(`UPDATE analytics_v2.provider_budgets SET blocked_until=GREATEST(COALESCE(blocked_until,$2),$2) WHERE id=$1`,[this.budgetId,blocked]);
   }
   for(const [name,value] of Object.entries(headers))if(/^x-ratelimit-.*remaining$/i.test(name)&&/^\d{1,9}$/.test(String(value))) {
    await query('UPDATE analytics_v2.provider_budgets SET remaining=LEAST(remaining,$2) WHERE id=$1',[this.budgetId,Number(value)]);
    if(Number(value)===0)await query(`UPDATE analytics_v2.provider_budgets SET status='held' WHERE id=$1`,[this.budgetId]);
   }
  });
 }
}
