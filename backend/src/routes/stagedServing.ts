import {AsyncLocalStorage} from 'node:async_hooks';
import {Router,type Request,type Response} from 'express';
import type {DataRuntime} from '../ops/dataRuntime';
import type {DatabaseQuery} from '../config/db';
import {selectStagedServing} from '../ops/stagedServingState';
import {createProductionReader} from '../ops/productionReader';
import {readLegacyServingReport} from '../ops/legacyServingReader';
import {createAnalyticsV2Router,type AnalyticsV2Options} from './analyticsV2';
import {requireWorkspaceContext} from '../multiplatform/workspaceContext';
import {RateLimiter,type SecurityConfig} from '../services/security';
import {createImageProxyRouter} from '../services/imageProxy';
const keys:Record<string,string[]>={overview:['days'],videos:['page','limit','sortBy','order','search'],channel:['days'],growth:['days'],calendar:['year','month'],'best-time':[],trends:[]};
function valid(endpoint:string,query:Record<string,unknown>){
 for(const [key,value] of Object.entries(query)){
  if(!keys[endpoint].includes(key)||typeof value!=='string'||value.length>500)return false;
  if(['days','page','limit','year','month'].includes(key)){
   const bounds:Record<string,[number,number]>={days:[1,365],page:[1,1000000],limit:[1,100],year:[2000,2100],month:[1,12]};
   if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<bounds[key][0]||Number(value)>bounds[key][1])return false;
  }
  if(key==='sortBy'&&!['views_count','likes_count','comments_count','shares_count','posted_at'].includes(value))return false;
  if(key==='order'&&!['asc','desc'].includes(value.toLowerCase()))return false;
 }
 return true;
}
/** Explicit local serving path. Reader selection and every business query share one read-only snapshot. */
export function createStagedServingRouter(runtime:DataRuntime,security:SecurityConfig,options:AnalyticsV2Options={}){
 if(runtime.mode!=='staging-v2'||!runtime.serving||!runtime.binding||!runtime.identity||!/^tiktok_stage_/.test(runtime.identity.database)||runtime.identity.port<55432||runtime.identity.port>55439||!/^[a-f0-9]{64}$/.test(runtime.identity.backupSha256)||runtime.config.schedulerMode!=='off')throw Error('VERIFIED_STAGING_SERVING_REQUIRED');
 const scope={workspaceId:runtime.binding.workspaceId,accountId:runtime.binding.accountId,sourceInstance:runtime.serving.sourceInstance};
 const binding={...runtime.binding},router=Router(),now=options.now??(()=>new Date());
 const requests=new AsyncLocalStorage<{query:DatabaseQuery;open:boolean}>();
 const query:DatabaseQuery=(sql,params)=>{const current=requests.getStore();if(!current?.open)throw Error('SERVING_SNAPSHOT_CLOSED');return current.query(sql,params);};
 const nested={...runtime,read:<T>(work:(query:DatabaseQuery)=>Promise<T>)=>work(query)};

 const v2=createAnalyticsV2Router(nested,security,options);
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 router.use(requireWorkspaceContext({SYNC_API_TOKEN:security.syncToken,DEFAULT_WORKSPACE_ID:binding.workspaceId}));
 router.use(createImageProxyRouter(runtime.database.query,options.fetch,options.limiter??new RateLimiter(runtime.database.query),undefined,{refreshAllowed:false,cacheMaxAgeSeconds:0,
  lookup:url=>runtime.read(async q=>{await selectStagedServing(q,scope);return createProductionReader(q,binding).image(url,now());})}));
 router.get('/:endpoint/:username',async(req,res)=>{
  const endpoint=String(req.params.endpoint);
  if(!Object.hasOwn(keys,endpoint)||req.params.username!==binding.username){res.status(404).json({status:'Error',code:'ACCOUNT_OR_REPORT_NOT_FOUND'});return;}
  if(!valid(endpoint,req.query)){res.status(400).json({status:'Error',code:'INVALID_PARAMETERS'});return;}
  const originalJson=res.json.bind(res);
  try{
   const result=await runtime.read(async q=>{
    const selection=await selectStagedServing(q,scope),context={query:q,open:true};
    if(selection.mode==='legacy'){const body=await readLegacyServingReport(q,binding.username,endpoint,req.query,now());if(!body||body.data===null)throw Error('SERVING_REPORT_FAILED');return {...body,apiVersion:1,serving:selection};}
    try{return await requests.run(context,async()=>{
     const body=await new Promise<any>((resolve,reject)=>{
      res.json=((value:unknown)=>{resolve(value);return res;}) as Response['json'];
      const handler=v2;
      handler(req as Request,res,(error?:unknown)=>error?reject(error):reject(Error('REPORT_NOT_FOUND')));
     });
     if(res.statusCode>=400||body?.status!=='Success')throw Error('SERVING_REPORT_FAILED');
     return {...body,apiVersion:selection.mode==='v2'?2:1,serving:selection};
    });}finally{context.open=false;res.json=originalJson;}
   });
   originalJson(result);
  }catch{
   res.json=originalJson;
   res.status(503).json({status:'Error',code:'SERVING_UNAVAILABLE'});
  }
 });
 return router;
}
