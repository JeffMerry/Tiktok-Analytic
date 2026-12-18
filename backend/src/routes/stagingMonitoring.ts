import {Router} from 'express';
import type {DataRuntime} from '../ops/dataRuntime';
import {collectStagingMonitoring} from '../ops/stagingMonitoring';
import {requireWorkspaceContext} from '../multiplatform/workspaceContext';
import type {SecurityConfig} from '../services/security';

/** No database-backed limiter: even polling errors must not mutate staging state. */
export function createStagingMonitoringRouter(runtime:DataRuntime,security:SecurityConfig){
  if(runtime.mode!=='staging-v2'||!runtime.monitoring||!runtime.serving||!runtime.binding||runtime.config.schedulerMode!=='off'||!runtime.identity||!/^tiktok_stage_/.test(runtime.identity.database)||runtime.identity.port<55432||runtime.identity.port>55439||!/^[a-f0-9]{64}$/.test(runtime.identity.backupSha256))throw Error('VERIFIED_STAGING_MONITORING_REQUIRED');
  const binding={...runtime.binding,sourceInstance:runtime.serving.sourceInstance,budgetId:runtime.monitoring.budgetId};
  const router=Router();let busy=false,lastStarted=Number.NEGATIVE_INFINITY;
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
  router.use(requireWorkspaceContext({SYNC_API_TOKEN:security.syncToken,DEFAULT_WORKSPACE_ID:binding.workspaceId}));
  router.all('/',async(req,res)=>{
    if(req.method!=='GET'){res.status(405).json({code:'METHOD_NOT_ALLOWED'});return;}
    if(Object.keys(req.query).length){res.status(400).json({code:'INVALID_PARAMETERS'});return;}
    if(busy||performance.now()-lastStarted<1000){res.setHeader('Retry-After','1');res.status(429).json({code:'MONITOR_POLL_LIMIT'});return;}
    busy=true;lastStarted=performance.now();
    try{const report=await runtime.read(q=>collectStagingMonitoring(q,binding));res.status(report.severity==='critical'?503:200).json(report);}
    catch{res.status(503).json({schemaVersion:1,scope:'verified-local-staging',severity:'critical',code:'MONITOR_UNAVAILABLE'});}
    finally{busy=false;}
  });
  return router;
}
