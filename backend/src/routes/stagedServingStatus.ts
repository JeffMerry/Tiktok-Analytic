import {Router} from 'express';
import type {DataRuntime} from '../ops/dataRuntime';import {selectStagedServing} from '../ops/stagedServingState';
import {requireWorkspaceContext} from '../multiplatform/workspaceContext';import {V2SyncStore} from '../multiplatform/v2SyncStore';
import {SyncStore} from '../services/syncStore';import {SyncService} from '../services/syncService';import {safeRunError,safeRunCode} from '../ops/runProgress';
import type {SecurityConfig} from '../services/security';import type {DatabaseQuery} from '../config/db';
/** Read-only status follows the same published reader as the report, never a stale fixed writer facade. */
export function createStagedServingStatusRouter(runtime:DataRuntime,security:SecurityConfig){
 if(!runtime.serving||!runtime.binding||runtime.mode!=='staging-v2')throw Error('VERIFIED_STAGING_SERVING_REQUIRED');
 const binding={...runtime.binding},scope={workspaceId:binding.workspaceId,accountId:binding.accountId,sourceInstance:runtime.serving.sourceInstance},router=Router();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 router.use(requireWorkspaceContext({SYNC_API_TOKEN:security.syncToken,DEFAULT_WORKSPACE_ID:binding.workspaceId}));
 router.get('/sync/:username',async(req,res)=>{
  if(req.params.username!==binding.username){res.status(404).json({success:false,code:'ACCOUNT_NOT_FOUND'});return;}
  try{
   const body=await runtime.read(async query=>{
    const selected=await selectStagedServing(query,scope);
    // A distinct wrapper avoids nesting the runtime's pinned-connection queue; methods below only SELECT.
    const q:DatabaseQuery=(sql,params)=>query(sql,params);
    const store=selected.mode==='v2'?new V2SyncStore(q,{workspaceId:binding.workspaceId,accountId:binding.accountId,providerId:'tiktok_rapidapi',policyVersion:'unused-read-only',accessBasis:'unused-read-only'}):new SyncStore({query:q,transaction:async()=>{throw Error('STATUS_IS_READ_ONLY');}});
    const service=new SyncService(store,{profile:async()=>{throw Error('STATUS_IS_READ_ONLY');},posts:async()=>{throw Error('STATUS_IS_READ_ONLY');}},runtime.config);
    const data=await service.status(binding.username);
    if(selected.mode==='legacy'){
     for(const row of data.history){row.error_code=safeRunCode(row.error_code);row.error_message=safeRunError(row.error_code);}
     data.latestRun=data.history[0]??null;
    }
    return {success:true,apiVersion:selected.mode==='v2'?2:1,serving:selected,data};
   });res.json(body);
  }catch{res.status(503).json({success:false,code:'SERVING_UNAVAILABLE'});}
 });return router;
}
