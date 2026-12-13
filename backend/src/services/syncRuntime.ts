import db from '../config/db';
import { readSyncConfig } from './syncConfig';
import { SyncStore } from './syncStore';
import { SyncService } from './syncService';
import { TikwmProvider } from './tiktokApi';

export const syncService = new SyncService(new SyncStore(db), new TikwmProvider(), readSyncConfig());
