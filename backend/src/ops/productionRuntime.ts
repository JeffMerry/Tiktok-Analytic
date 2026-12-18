import type {ProductionAccountBinding} from './policyEvidence';
import {isProductionWriterContext, type ProductionWriterContext} from './productionWriterContext';
import {V2SyncStore,onStage} from '../multiplatform/v2SyncStore';
import {pauseV2Admission} from '../multiplatform/runtimeAdmission';
import {SyncService,type RuntimeStore} from '../services/syncService';
import {normalizeUsername,type SyncConfig} from '../services/syncConfig';
import {SyncError,type SyncMode,type SyncSource,type TikTokProvider} from '../services/syncTypes';
import {AsyncLocalStorage} from 'node:async_hooks';
import {isBudgetedProvider,withProviderBudget} from './budgetedProvider';

export interface RequestReservation {
  workspaceId: string; accountId: string; providerId: 'tiktok_rapidapi'; runId: string; releaseSha: string;
}
export interface ProductionRuntimeOptions {
  /** Must atomically reserve shared quota before dispatch; no default/no-op production implementation. */
  reserveRequest?: (request: Readonly<RequestReservation>) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
}

/** Server-only core; not an environment mode or HTTP activation path. All dependencies must be supplied explicitly. */
export function createProductionRuntime(context: ProductionWriterContext, binding: ProductionAccountBinding,
  provider: TikTokProvider, config: SyncConfig, options: ProductionRuntimeOptions) {
  if (!isProductionWriterContext(context)) throw new Error('PRODUCTION_WRITER_CONTEXT_REQUIRED');
  if (!binding || (['workspaceId','accountId','providerId','policyVersion','accessBasis'] as const).some(key => binding[key] !== context.binding[key])) {
    throw new Error('PRODUCTION_RUNTIME_BINDING_MISMATCH');
  }
  if (!provider || typeof provider.profile !== 'function' || typeof provider.posts !== 'function') throw new Error('PRODUCTION_PROVIDER_REQUIRED');
  if (config.schedulerMode !== 'off') throw new Error('PRODUCTION_SCHEDULER_AUTHORITY_NOT_READY');
  const transportBudgeted=isBudgetedProvider(provider);
  if (!transportBudgeted&&typeof options?.reserveRequest !== 'function') throw new Error('PRODUCTION_REQUEST_RESERVATION_REQUIRED');
  context.assertFresh();
  const reserveRequest=options.reserveRequest;
  const requests=new AsyncLocalStorage<{request?:RequestReservation}>();
  const dispatch=<T>(work:()=>Promise<T>):Promise<T>=>{
    if(!transportBudgeted)return work();
    const request=requests.getStore()?.request;
    if(!request)throw new Error('PRODUCTION_REQUEST_SCOPE_REQUIRED');
    return withProviderBudget(provider,request,context.username,work,async()=>{context.assertFresh();await store.assertLease(context.username,request.runId);});
  };
  const fetchProfile=provider.profile.bind(provider),fetchPosts=provider.posts.bind(provider);
  const boundProvider: TikTokProvider={
    profile:async username=>{
      context.assertFresh();
      const value=await dispatch(()=>fetchProfile(username));
      if(normalizeUsername(value.username)!==context.username) throw new SyncError('PROVIDER_ACCOUNT_MISMATCH','Provider returned a different account');
      return value;
    },
    posts:(username,cursor)=>{context.assertFresh();return dispatch(()=>fetchPosts(username,cursor));},
  };
  const fixed = Object.freeze({...context.binding}),settings = Object.freeze({...config});
  const store = new V2SyncStore(context.query,{workspaceId:fixed.workspaceId,accountId:fixed.accountId,providerId:fixed.providerId,policyVersion:fixed.policyVersion,accessBasis:fixed.accessBasis});
  const active = new Set<string>();
  let closing = false;
  const runtimeStore: RuntimeStore = {
    acquire: async (username,source,mode) => {
      if (closing) throw new Error('PRODUCTION_RUNTIME_CLOSED');
      context.assertFresh();
      const result = await store.acquire(username,source,mode);
      if (result) active.add(result.id);
      return result;
    },
    requestStarted: async (username,id) => {
      await store.assertLease(username,id);
      const request=Object.freeze({...fixed,runId:id,releaseSha:context.releaseSha});
      if(transportBudgeted){const scope=requests.getStore();if(!scope)throw Error('PRODUCTION_REQUEST_SCOPE_REQUIRED');scope.request=request;}
      else await reserveRequest!(request);
      context.assertFresh();
      // Quota reservation can await another process; recheck the lease afterwards.
      await store.requestStarted(username,id);
    },
    saveProfile: (...args) => store.saveProfile(...args),
    saveVideo: (...args) => store.saveVideo(...args),
    pageSaved: (...args) => store.pageSaved(...args),
    cursorSaved: (...args) => store.cursorSaved(...args),
    savePageAtomic: (...args) => store.savePageAtomic(...args),
    status: (...args) => store.status(...args),
    finish: (...args) => store.finish(...args),
  };
  const service = new SyncService(runtimeStore,boundProvider,settings,options.wait,id => {active.delete(id);});
  function validate(value: unknown,source?: SyncSource,mode?: SyncMode,work=false) {
    if (closing) throw new Error('PRODUCTION_RUNTIME_CLOSED');
    context.assertFresh();
    if (normalizeUsername(value) !== context.username) throw new Error('PRODUCTION_RUNTIME_ACCOUNT_MISMATCH');
    if (work && source !== 'manual' && source !== 'backfill') throw new Error('PRODUCTION_SCHEDULER_AUTHORITY_NOT_READY');
    if (work && !['latest','rotating','backfill'].includes(mode as string)) throw new Error('PRODUCTION_RUNTIME_MODE_INVALID');
  }
  return Object.freeze({
    kind: 'production-runtime-core' as const, config: settings, binding: fixed,
    releaseSha: context.releaseSha, metadataRefreshAllowed: false as const,
    run: async (value: unknown,source: SyncSource,mode: SyncMode) => {validate(value,source,mode,true);return requests.run({},()=>service.run(value,source,mode));},
    start: async (value: unknown,source: SyncSource,mode: SyncMode) => {validate(value,source,mode,true);return requests.run({},()=>service.start(value,source,mode));},
    status: async (value: unknown) => {validate(value);return service.status(value);},
    /** Shared ownership row fences acquisitions from every worker; existing leased writes may drain. No resume/cutover shortcut. */
    pause: () => onStage(context.query,() => pauseV2Admission(context.query,fixed)),
    close: () => onStage(context.query,async () => {
      if (active.size) throw new Error('PRODUCTION_RUNTIME_NOT_DRAINED');
      closing = true; await context.close();
    }),
  });
}
