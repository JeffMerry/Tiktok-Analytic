import path from 'path';
import db from '../config/db';
import { readSyncConfig } from './syncConfig';
import { TikwmProvider } from './tiktokApi';
import { createSyncRuntime } from '../multiplatform/runtimeFactory';
import { openVerifiedStage } from '../multiplatform/stagingContext';

const config=readSyncConfig();
const mode=process.env.SYNC_WRITER_MODE??'legacy';
if (!['legacy','staging-legacy','staging-v2'].includes(mode)) throw new Error('Invalid SYNC_WRITER_MODE');
if (mode!=='legacy'&&config.schedulerMode!=='off') throw new Error('Staging runtime requires scheduler off');
if (mode==='staging-v2'&&process.env.SYNC_PROVIDER_ID!=='tiktok_rapidapi') throw new Error('TikWM adapter requires SYNC_PROVIDER_ID=tiktok_rapidapi');
const legacy=mode==='legacy'?createSyncRuntime({database:db,provider:new TikwmProvider(),config}):undefined;
let staged: Promise<ReturnType<typeof createSyncRuntime>> | undefined;
function runtime() {
  if (legacy) return Promise.resolve(legacy);
  return staged??=openVerifiedStage(process.env.STAGING_ROOT??path.resolve(__dirname,'../../..')).then(stage=>{
    try { return createSyncRuntime({mode,stage,config,provider:new TikwmProvider(),workspaceId:process.env.SYNC_WORKSPACE_ID,providerId:process.env.SYNC_PROVIDER_ID,policyVersion:process.env.SYNC_POLICY_VERSION,accessBasis:process.env.SYNC_ACCESS_BASIS}); }
    catch(error) { void stage.close();throw error; }
  });
}
/** Keep the existing service contract while deferring staging connection verification until use. */
export const syncService={config,
  run: async (...args: Parameters<ReturnType<typeof createSyncRuntime>['run']>)=>(await runtime()).run(...args),
  start: async (...args: Parameters<ReturnType<typeof createSyncRuntime>['start']>)=>(await runtime()).start(...args),
  status: async (...args: Parameters<ReturnType<typeof createSyncRuntime>['status']>)=>(await runtime()).status(...args),
};
