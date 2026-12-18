import path from 'path';
import type { Database, DatabaseQuery } from '../config/db';
import type { StageIdentity } from '../multiplatform/contracts';
import { openVerifiedStage, type VerifiedStage } from '../multiplatform/stagingContext';
import { createSyncRuntime } from '../multiplatform/runtimeFactory';
import { onStage } from '../multiplatform/v2SyncStore';
import { normalizeUsername, readSyncConfig, type SyncConfig } from '../services/syncConfig';
import type { SyncService } from '../services/syncService';
import type { TikTokProvider } from '../services/syncTypes';
import { TikwmProvider } from '../services/tiktokApi';
import {applySyncAdmission,readAdmissionMode} from '../services/syncAdmission';

export type DataRuntime = {
  mode: 'legacy'|'staging-legacy'|'staging-v2'; database: Database; sync: SyncService; config: SyncConfig;
  binding?: {workspaceId:string;accountId:string;username:string;requiredOperation:'verify'};
  identity?: StageIdentity;
  metadataRefreshAllowed?: boolean;
  serving?: {sourceInstance:string};
  monitoring?: {budgetId?:string};
  read<T>(work:(query:DatabaseQuery)=>Promise<T>):Promise<T>;
  close():Promise<void>;
};
export type DataRuntimeOptions = {env?:NodeJS.ProcessEnv;legacyDatabase?:Database;provider?:TikTokProvider;
  openStage?:(root:string)=>Promise<VerifiedStage>;wait?:(ms:number)=>Promise<void>};

export async function createDataRuntime(options:DataRuntimeOptions={}):Promise<DataRuntime> {
  const env=options.env??process.env, mode=env.SYNC_WRITER_MODE??'legacy';
  if(mode!=='legacy'&&mode!=='staging-legacy'&&mode!=='staging-v2') throw new Error('Invalid SYNC_WRITER_MODE');
  if(env.DATA_READER_MODE!==undefined && env.DATA_READER_MODE!==mode) throw new Error('DATA_READER_MODE must match SYNC_WRITER_MODE');
  const config=readSyncConfig(env);
  if(env.STAGING_SERVING_ENABLED!==undefined&&!['true','false'].includes(env.STAGING_SERVING_ENABLED))throw Error('Invalid STAGING_SERVING_ENABLED');
  const serving=env.STAGING_SERVING_ENABLED==='true';
  if(serving&&(mode!=='staging-v2'||!env.STAGING_SERVING_SOURCE_INSTANCE||env.STAGING_SERVING_SOURCE_INSTANCE.length>256))throw Error('Serving requires an explicit staging-v2 source');
  if(serving&&!options.provider)throw Error('Staged serving requires an explicitly supplied provider');
  if(env.STAGING_MONITORING_ENABLED!==undefined&&!['true','false'].includes(env.STAGING_MONITORING_ENABLED))throw Error('Invalid STAGING_MONITORING_ENABLED');
  const monitoring=env.STAGING_MONITORING_ENABLED==='true';
  if(monitoring&&!serving)throw Error('Staged monitoring requires explicit staged serving');
  if(env.STAGING_MONITORING_BUDGET_ID!==undefined&&(!monitoring||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(env.STAGING_MONITORING_BUDGET_ID)))throw Error('Invalid staging monitoring budget binding');
  const admission=readAdmissionMode(env.SYNC_ADMISSION_MODE);
  if(admission==='paused'&&config.schedulerMode!=='off') throw new Error('Paused admission requires scheduler off');
  if(mode==='legacy') {
    const database=options.legacyDatabase??(await import('../config/db')).default;
    const sync=applySyncAdmission(createSyncRuntime({database,provider:options.provider??new TikwmProvider(),config,wait:options.wait,workspaceId:env.SYNC_WORKSPACE_ID}),admission);
    return {mode,database,sync,config,metadataRefreshAllowed:admission==='open'&&!env.SYNC_WORKSPACE_ID,read:work=>database.transaction(work),close:async()=>{}};
  }
  if(config.schedulerMode!=='off') throw new Error('Staging runtime requires scheduler off');
  if(!env.SYNC_WORKSPACE_ID) throw new Error('Staging runtime requires SYNC_WORKSPACE_ID');
  if(mode==='staging-v2'&&(!env.SYNC_PROVIDER_ID||!env.SYNC_POLICY_VERSION||!env.SYNC_ACCESS_BASIS)) throw new Error('V2 runtime requires provider and policy binding');
  if(mode==='staging-v2'&&!options.provider&&env.SYNC_PROVIDER_ID!=='tiktok_rapidapi') throw new Error('TikWM adapter requires SYNC_PROVIDER_ID=tiktok_rapidapi');
  const stage=await (options.openStage??openVerifiedStage)(env.STAGING_ROOT??path.resolve(__dirname,'../../..'));
  try {
    const database:Database={query:(sql,params)=>onStage(stage.query,()=>stage.query(sql,params)),transaction:work=>onStage(stage.query,async()=>{
      await stage.query('BEGIN');try {const result=await work(stage.query);await stage.query('COMMIT');return result;}
      catch(error){await stage.query('ROLLBACK');throw error;}
    })};
    const accounts=await database.query(`SELECT id,current_handle,platform FROM analytics_v2.platform_accounts WHERE workspace_id=$1${env.SYNC_ACCOUNT_ID?' AND id=$2':''}`,
      env.SYNC_ACCOUNT_ID?[env.SYNC_WORKSPACE_ID,env.SYNC_ACCOUNT_ID]:[env.SYNC_WORKSPACE_ID]);
    if(accounts.rows.length!==1) throw new Error('Staging runtime requires exactly one selected account');
    const account=accounts.rows[0];
    if(account.platform!=='tiktok'||typeof account.current_handle!=='string'||normalizeUsername(account.current_handle)!==account.current_handle) throw new Error('Invalid bound TikTok account');
    if(serving){
      const source=await database.query(`SELECT legacy_id FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND target_id=$2 AND entity='channels' AND source_instance=$3`,[env.SYNC_WORKSPACE_ID,account.id,env.STAGING_SERVING_SOURCE_INSTANCE]);
      if(source.rows.length!==1)throw Error('Serving source is not bound to the account');
    }
    if(mode==='staging-v2') {
      const policy=await database.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE id=$1 AND provider=$2 AND access_basis=$3 AND allowed_operations ? 'sync' AND effective_at<=now()`,[env.SYNC_POLICY_VERSION,env.SYNC_PROVIDER_ID,env.SYNC_ACCESS_BASIS]);
      if(policy.rows.length!==1) throw new Error('Policy does not authorize bound sync');
    }
    const binding={workspaceId:env.SYNC_WORKSPACE_ID,accountId:String(account.id),username:account.current_handle,requiredOperation:'verify' as const};
    const sync=createSyncRuntime({mode,stage,config,provider:options.provider??new TikwmProvider(),workspaceId:binding.workspaceId,providerId:env.SYNC_PROVIDER_ID,policyVersion:env.SYNC_POLICY_VERSION,accessBasis:env.SYNC_ACCESS_BASIS,wait:options.wait});
    for(const method of ['run','start','status'] as const) {
      const original=sync[method].bind(sync) as (...args:any[])=>Promise<any>;
      (sync as any)[method]=async(value:unknown,...args:any[])=>{
        if(normalizeUsername(value)!==binding.username) throw new Error('Account is not bound to this runtime');
        return original(value,...args);
      };
    }
    applySyncAdmission(sync,admission);
    return {mode,database,sync,config,binding,identity:stage.identity,metadataRefreshAllowed:false,
      ...(serving?{serving:{sourceInstance:env.STAGING_SERVING_SOURCE_INSTANCE!}}:{}),
      ...(monitoring?{monitoring:{budgetId:env.STAGING_MONITORING_BUDGET_ID}}:{}),
      read:work=>onStage(stage.query,async()=>{
        await stage.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        try {const result=await work(stage.query);await stage.query('COMMIT');return result;}
        catch(error){await stage.query('ROLLBACK');throw error;}
      }),close:()=>onStage(stage.query,()=>stage.close())};
  } catch(error) {await stage.close();throw error;}
}
let singleton:Promise<DataRuntime>|undefined;
export function getDataRuntime(env:NodeJS.ProcessEnv=process.env):Promise<DataRuntime> {
  return singleton??=createDataRuntime({env});
}
