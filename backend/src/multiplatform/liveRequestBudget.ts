import axios, {AxiosInstance, AxiosRequestConfig} from 'axios';
import {SyncError} from '../services/syncTypes';
import {openSync, writeFileSync, fsyncSync, closeSync, ftruncateSync} from 'node:fs';

type Observation = {endpoint:string; status:number|null; quota:Record<string,string>; responseKeys:string[]; dataKeys:string[]};
export interface LiveBudgetOptions {
 stateFile:string; limit:3; host:string; username:string; apiKey:string;
 client?:Pick<AxiosInstance,'get'>; minDelayMs?:number; now?:()=>number; wait?:(ms:number)=>Promise<void>;
}

/** Single-use, fail-closed ledger. It deliberately cannot resume or reset a prior run. */
export function createBudgetedClient(options:LiveBudgetOptions) {
 if(options.host!=='tiktok-scraper7.p.rapidapi.com'||options.username!=='jjayallday'||options.limit!==3||!options.apiKey) throw new Error('Invalid approved live request settings');
 if(options.minDelayMs!==undefined&&(!Number.isFinite(options.minDelayMs)||options.minDelayMs<2000)) throw new Error('Minimum request spacing is 2000ms');
 const state:{limit:number; attempted:number; stopped:boolean; observations:Observation[]}={limit:3,attempted:0,stopped:false,observations:[]};
 const persist=()=>{
  const fd=openSync(options.stateFile,'r+');
  try{const json=JSON.stringify(state);writeFileSync(fd,json);ftruncateSync(fd,Buffer.byteLength(json));fsyncSync(fd);}finally{closeSync(fd);}
 };
 try{const fd=openSync(options.stateFile,'wx',0o600);try{const json=JSON.stringify(state);writeFileSync(fd,json);ftruncateSync(fd,Buffer.byteLength(json));fsyncSync(fd);}finally{closeSync(fd);}}catch{throw new Error('Live request state file must be new and writable');}
 const transport=options.client??axios.create();
 const now=options.now??Date.now;
 const wait=options.wait??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
 let tail:Promise<unknown>=Promise.resolve();let lastStart:number|undefined;
 const keys=(value:unknown):string[]=>value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value).filter(k=>/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)&&!k.includes(options.apiKey)).slice(0,80):[];
 const validate=(url:string,config:AxiosRequestConfig|undefined)=>{
  if(!['/user/info','/user/posts'].includes(url)||!config||Object.keys(config).some(k=>k!=='params'))throw new Error('Unapproved live request');
  const p=config.params;
  if(!p||Object.getPrototypeOf(p)!==Object.prototype||p.unique_id!==options.username)throw new Error('Unapproved live request parameters');
  const allowed=url==='/user/info'?['unique_id']:['unique_id','count','sort_type','cursor'];
  if(Object.keys(p).some(k=>!allowed.includes(k)))throw new Error('Unapproved live request parameters');
  if(url==='/user/posts'&&(p.count!==30||p.sort_type!==0||typeof p.cursor!=='string'||!/^\d{1,256}$/.test(p.cursor)))throw new Error('Unapproved live request parameters');
  return {...p};
 };
 const get=(url:string,config?:AxiosRequestConfig)=>{
  let params:Record<string,unknown>;
  try{params=validate(url,config);}catch{ return Promise.reject(new Error('Unapproved live request')); }
  const run=async()=>{
   if(state.stopped||state.attempted>=3)throw new SyncError('REQUEST_BUDGET_EXCEEDED','คำขอ TikTok ถึงขีดจำกัดการทดสอบแล้ว');
   if(lastStart!==undefined)await wait(Math.max(0,(options.minDelayMs??2000)-(now()-lastStart)));
   state.attempted++;lastStart=now();
   try{persist();}catch{state.stopped=true;throw new Error('Live request state persistence failed');}
   let response:any;
   try{
    response=await transport.get(url,{baseURL:`https://${options.host}`,params,headers:{'x-rapidapi-host':options.host,'x-rapidapi-key':options.apiKey},maxRedirects:0,proxy:false,timeout:15000,maxContentLength:2*1024*1024,validateStatus:()=>true});
   }catch(error:unknown){
    const e=error as {response?:unknown};response=e?.response;
   }
   const status=Number.isInteger(response?.status)?response.status:null;
   const quota:Record<string,string>={};
   for(const [raw,value] of Object.entries(response?.headers??{})){
    const name=raw.toLowerCase();const str=String(value);
    if((/^x-ratelimit-[a-z0-9-]{1,80}$/.test(name)||name==='retry-after')&&/^\d{1,16}(?:\.\d{1,6})?$/.test(str)){
     quota[name]=str;if(name.includes('remaining')&&Number(str)===0)state.stopped=true;
    }
   }
   if(status===null||status<200||status>=300)state.stopped=true;
   state.observations.push({endpoint:url,status,quota,responseKeys:keys(response?.data),dataKeys:keys(response?.data?.data)});
   try{persist();}catch{state.stopped=true;throw new Error('Live request state persistence failed');}
   if(status===429)throw new SyncError('UPSTREAM_RATE_LIMIT','ถึงขีดจำกัดคำขอ TikTok กรุณาลองใหม่ภายหลัง');
   if(status===null||status<200||status>=300)throw new Error(status===null?'Live request transport failed':`Live request HTTP ${status}`);
   return response;
  };
  const result=tail.then(run);tail=result.catch(()=>undefined);return result;
 };
 return {client:{get} as Pick<AxiosInstance,'get'>,report:()=>structuredClone(state)};
}
