import {Router} from 'express';
import type {DataRuntime} from '../ops/dataRuntime';
import type {DatabaseQuery} from '../config/db';
import {createProductionReader} from '../ops/productionReader';
import {requireWorkspaceContext} from '../multiplatform/workspaceContext';
import {RateLimiter,type SecurityConfig} from '../services/security';
import {createImageProxyRouter,download} from '../services/imageProxy';
export interface AnalyticsV2Options {fetch?:typeof download;limiter?:Pick<RateLimiter,'consume'>;now?:()=>Date}
class OwnershipUnavailable extends Error {}
function number(value:unknown,fallback:number,min:number,max:number) {
 if(value===undefined)return fallback;
 if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)throw Error('Invalid parameter');
 return Number(value);
}
export function createAnalyticsV2Router(runtime:DataRuntime,security:SecurityConfig,options:AnalyticsV2Options={}) {
 if(runtime.mode!=='staging-v2'||!runtime.binding)throw Error('V2 analytics requires a bound staging-v2 runtime');
 const binding={...runtime.binding},router=Router(),now=options.now??(()=>new Date());
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 router.use(requireWorkspaceContext({SYNC_API_TOKEN:security.syncToken,DEFAULT_WORKSPACE_ID:binding.workspaceId}));
 const read=<T>(work:(reader:ReturnType<typeof createProductionReader>,date:Date)=>Promise<T>)=>runtime.read(async(query:DatabaseQuery)=>{
  const owner=await query(`SELECT writer,provider FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2`,[binding.workspaceId,binding.accountId]);
  if(owner.rows.length!==1||owner.rows[0].writer!=='v2'||owner.rows[0].provider!=='tiktok_rapidapi')throw new OwnershipUnavailable();
  return work(createProductionReader(query,binding),now());
 });
 router.use(createImageProxyRouter(runtime.database.query,options.fetch,options.limiter??new RateLimiter(runtime.database.query),undefined,
  {refreshAllowed:false,cacheMaxAgeSeconds:0,lookup:url=>read((reader,date)=>reader.image(url,date))}));
 const endpoints=['overview','videos','channel','growth','calendar','best-time','trends'] as const;
 for(const endpoint of endpoints)router.get(`/${endpoint}/:username`,async(req,res)=>{
  if(req.params.username!==binding.username){res.status(404).json({apiVersion:2,status:'Error',code:'ACCOUNT_NOT_FOUND'});return;}
  let days=7,page=1,limit=20,year=now().getUTCFullYear(),month=now().getUTCMonth()+1,sortBy='posted_at',order='DESC',search:string|undefined;
  try {
   if(['overview','channel','growth'].includes(endpoint))days=number(req.query.days,7,1,365);
   if(endpoint==='calendar'){year=number(req.query.year,year,2000,2100);month=number(req.query.month,month,1,12);}
   if(endpoint==='videos'){
    page=number(req.query.page,1,1,1000000);limit=number(req.query.limit,20,1,100);
    if(req.query.sortBy!==undefined){if(typeof req.query.sortBy!=='string'||!['views_count','likes_count','comments_count','shares_count','posted_at'].includes(req.query.sortBy))throw Error();sortBy=req.query.sortBy;}
    if(req.query.order!==undefined){if(typeof req.query.order!=='string'||!['ASC','DESC','asc','desc'].includes(req.query.order))throw Error();order=req.query.order;}
    if(req.query.search!==undefined){if(typeof req.query.search!=='string'||req.query.search.length>500)throw Error();search=req.query.search;}
   }
  }catch{res.status(400).json({apiVersion:2,status:'Error',code:'INVALID_PARAMETERS'});return;}
  try {
   const data=await read<unknown>((reader,date)=>{
    switch(endpoint){
     case 'overview':return reader.overview(binding.username,days,date);
     case 'channel':return reader.channel(binding.username,days,date);
     case 'videos':return reader.videos(binding.username,{page,limit,sortBy,order,search},date);
     case 'growth':return reader.growth(binding.username,days,date);
     case 'calendar':return reader.calendar(binding.username,year,month,date);
     case 'best-time':return reader.bestTime(binding.username,date);
     case 'trends':return reader.trends(binding.username,date);
    }
   });
   if(data===null){res.status(404).json({apiVersion:2,status:'Error',code:'ACCOUNT_NOT_FOUND'});return;}
   res.json({apiVersion:2,status:'Success',data});
  }catch(error){res.status(error instanceof OwnershipUnavailable?503:500).json({apiVersion:2,status:'Error',code:error instanceof OwnershipUnavailable?'READER_UNAVAILABLE':'REPORT_UNAVAILABLE'});}
 });
 return router;
}
