import type { Database } from '../config/db';
import type { SyncConfig } from '../services/syncConfig';
import { SyncService } from '../services/syncService';
import { SyncStore } from '../services/syncStore';
import type { TikTokProvider } from '../services/syncTypes';
import type { VerifiedStage } from './stagingContext';
import { transaction } from './tiktokWriter';
import { createLegacyFence } from './legacyFence';
import { V2SyncStore, onStage } from './v2SyncStore';

export type RuntimeOptions = {
  database?: Database; provider: TikTokProvider; config: SyncConfig;
  mode?: string; workspaceId?: string; stage?: VerifiedStage;
  providerId?: string; policyVersion?: string; accessBasis?: string;
  wait?: (ms:number)=>Promise<void>;
};
export function createSyncRuntime(o: RuntimeOptions): SyncService {
  const mode=o.mode??'legacy';
  if (mode!=='legacy'&&mode!=='staging-legacy'&&mode!=='staging-v2') throw new Error('Invalid SYNC_WRITER_MODE');
  if (mode==='legacy') {
    if (!o.database) throw new Error('Legacy runtime requires a database');
    return new SyncService(new SyncStore(o.database,o.workspaceId?createLegacyFence(o.workspaceId):undefined),o.provider,o.config,o.wait);
  }
  const {stage,workspaceId,providerId,policyVersion,accessBasis}=o;
  if (!stage || !/^tiktok_stage_/.test(stage.identity.database) || stage.identity.port<55432 || stage.identity.port>55439 || !/^[a-f0-9]{64}$/.test(stage.identity.backupSha256)) throw new Error('Staging runtime requires a verified local stage');
  if (o.config.schedulerMode!=='off') throw new Error('Staging runtime requires scheduler off');
  if (!workspaceId) throw new Error('Staging runtime requires a server-selected workspace');
  if (mode==='staging-legacy') {
    const database:Database={
      query:(sql,params)=>onStage(stage.query,()=>stage.query(sql,params)),
      transaction:work=>onStage(stage.query,()=>transaction(stage.query,()=>work(stage.query))),
    };
    return new SyncService(new SyncStore(database,createLegacyFence(workspaceId)),o.provider,o.config,o.wait);
  }
  if (!workspaceId||!providerId||!policyVersion||!accessBasis) throw new Error('V2 runtime requires server-selected workspace, provider and policy');
  return new SyncService(new V2SyncStore(stage.query,{workspaceId,providerId,policyVersion,accessBasis}),o.provider,o.config,o.wait);
}
