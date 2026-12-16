import { getDataRuntime } from '../ops/dataRuntime';
import { readSyncConfig } from './syncConfig';
import type { SyncService } from './syncService';
/** The HTTP readers and sync facade share one verified runtime and pinned stage connection. */
export const syncService={config:readSyncConfig(),
  run:async(...args:Parameters<SyncService['run']>)=>(await getDataRuntime()).sync.run(...args),
  start:async(...args:Parameters<SyncService['start']>)=>(await getDataRuntime()).sync.start(...args),
  status:async(...args:Parameters<SyncService['status']>)=>(await getDataRuntime()).sync.status(...args),
};
