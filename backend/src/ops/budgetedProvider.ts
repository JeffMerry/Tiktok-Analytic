import {AsyncLocalStorage} from 'node:async_hooks';
import axios,{type AxiosInstance} from 'axios';
import {TikwmProvider} from '../services/tiktokApi';
import {normalizeUsername} from '../services/syncConfig';
import {SyncError,type TikTokProvider} from '../services/syncTypes';
import type {RequestReservation} from './productionRuntime';
import {ProductionBudget} from './productionBudget';
type DispatchScope={request:RequestReservation;authorize:()=>Promise<void>};
const providers=new WeakMap<TikTokProvider,{scope:AsyncLocalStorage<DispatchScope>;username:string}>();
export const isBudgetedProvider=(provider:TikTokProvider)=>providers.has(provider);
export function withProviderBudget<T>(provider:TikTokProvider,request:RequestReservation,username:string,work:()=>Promise<T>,authorize:()=>Promise<void>):Promise<T>{
 const issued=providers.get(provider);
 if(!issued||issued.username!==username)throw new SyncError('BUDGET_SCOPE_MISMATCH','Provider scope mismatch');
 return issued.scope.run({request:{...request},authorize},work);
}
/** The owned axios instance has no retries/interceptors/fallback. Redirects are disabled for every attempt. */
export function createBudgetedProvider(options:{budget:ProductionBudget;host:string;apiKey:string;username:string;transport?:Pick<AxiosInstance,'get'>}) {
 if(!/^[a-z0-9-]+\.p\.rapidapi\.com$/.test(options.host)||!options.apiKey||normalizeUsername(options.username)!==options.username)throw Error('INVALID_BUDGETED_PROVIDER');
 const {budget,host,apiKey,username}=options,transport=options.transport??axios.create();
 const scope=new AsyncLocalStorage<DispatchScope>();
 const client:Pick<AxiosInstance,'get'>={get:async(url:string,config:any)=>{
  const dispatch=scope.getStore(),request=dispatch?.request;
  if(!request||!['/user/info','/user/posts'].includes(url)||config?.params?.unique_id!==username||Object.keys(config??{}).some(k=>k!=='params'))throw new SyncError('BUDGET_SCOPE_MISMATCH','Unapproved transport request');
  const allowed=url==='/user/info'?['unique_id']:['unique_id','count','sort_type','cursor'];
  if(Object.keys(config.params).some(k=>!allowed.includes(k))||url==='/user/posts'&&(config.params.count!==30||config.params.sort_type!==0||typeof config.params.cursor!=='string'||!/^\d{1,256}$/.test(config.params.cursor)))throw new SyncError('BUDGET_SCOPE_MISMATCH','Unapproved transport parameters');
  const id=await budget.reserve(request,url as '/user/info'|'/user/posts');
  const deadline=await budget.authorize(id);
  await dispatch!.authorize();
  if(Date.now()>=deadline)throw new SyncError('QUOTA_EXHAUSTED','Shared request budget unavailable');
  let response:any;
  try{response=await transport.get(url,{baseURL:`https://${host}`,params:{...config.params},headers:{'x-rapidapi-key':apiKey,'x-rapidapi-host':host},proxy:false,maxRedirects:0,timeout:15000,maxContentLength:2*1024*1024,validateStatus:()=>true});}
  catch{await budget.complete(id,null);throw new SyncError('UPSTREAM_UNAVAILABLE','Transport failed; reservation retained');}
  await budget.complete(id,Number.isInteger(response.status)?response.status:null,response.headers??{});
  if(response.status===429)throw new SyncError('UPSTREAM_RATE_LIMIT','Provider rate limit; retry is blocked');
  if(response.status<200||response.status>=300)throw new SyncError('UPSTREAM_UNAVAILABLE','Provider request failed');
  return response;
 }};
 const provider=new TikwmProvider(client);providers.set(provider,{scope,username});return provider;
}
