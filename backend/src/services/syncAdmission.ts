import type {SyncService} from './syncService';
import {SyncError} from './syncTypes';

export function readAdmissionMode(value: string | undefined): 'open'|'paused' {
  if (value === undefined || value === 'open') return 'open';
  if (value === 'paused') return 'paused';
  throw new Error('Invalid SYNC_ADMISSION_MODE');
}
/** Startup maintenance fence. Shared per-account ownership remains the cross-worker authority. */
export function applySyncAdmission(service: SyncService, mode: 'open'|'paused'): SyncService {
  if (mode === 'paused') {
    const reject = async () => {throw new SyncError('WRITER_PAUSED','หยุดรับงานอัปเดตระหว่าง maintenance');};
    service.run = reject;
    service.start = reject;
  }
  return service;
}
