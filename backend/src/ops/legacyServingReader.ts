import type {DatabaseQuery} from '../config/db';
import {getOverview} from '../services/overviewModel';
import {getGrowth} from '../services/growth';
const iso=(v:any)=>v==null?null:new Date(v).toISOString();
const total=(rows:any[],key:string)=>rows.some(r=>r[key]==null)?null:rows.reduce((n,r)=>n+Number(r[key]),0);
const average=(rows:any[],key:string)=>!rows.length||rows.some(r=>r[key]==null)?null:Number((rows.reduce((n,r)=>n+Number(r[key]),0)/rows.length).toFixed(2));
/** Read public data only after the scoped replay/snapshot gate. No COALESCE-to-zero for unknown measurements. */
export async function readLegacyServingReport(query:DatabaseQuery,username:string,endpoint:string,params:Record<string,any>,now=new Date()){
 const channel=(await query('SELECT * FROM public.channels WHERE username=$1',[username])).rows[0];if(!channel)return null;
 const days=Number(params.days??7);
 if(endpoint==='overview')return {status:'Success',data:await getOverview(username,days,query,now)};
 if(endpoint==='growth')return {status:'Success',data:await getGrowth(channel.id,days,query)};
 if(endpoint==='trends')return {status:'Success',data:(await query('SELECT record_date,followers,total_likes,video_count FROM public.channel_daily_stats WHERE channel_id=$1 ORDER BY record_date',[channel.id])).rows};
 const rows:Record<string,any>[]=(await query(`SELECT v.id,v.video_id,v.caption,v.cover_url,v.duration,v.posted_at,
  to_char(v.posted_at AT TIME ZONE 'Asia/Bangkok','YYYY-MM-DD') AS posted_date,
  vs.views,vs.likes,vs.comments,vs.shares,vs.favorites,vs.fetched_at
  FROM public.videos v LEFT JOIN LATERAL(SELECT * FROM public.video_stats s WHERE s.video_id=v.id AND (v.posted_at IS NULL OR s.fetched_at>=v.posted_at) ORDER BY fetched_at DESC,id DESC LIMIT 1)vs ON true
  WHERE v.channel_id=$1`,[channel.id])).rows.map(v=>({...v,posted_at:iso(v.posted_at),engagement:v.views==null||Number(v.views)<=0||[v.likes,v.comments,v.shares].some(n=>n==null)?null:Number(((Number(v.likes)+Number(v.comments)+Number(v.shares))*100/Number(v.views)).toFixed(2))}));
 if(endpoint==='videos'){
  const sort:Record<string,string>={views_count:'views',likes_count:'likes',comments_count:'comments',shares_count:'shares',posted_at:'posted_at'};
  const key=sort[params.sortBy??'posted_at'],direction=String(params.order??'DESC').toUpperCase()==='DESC'?-1:1;
  const filtered=rows.filter(v=>!params.search||String(v.caption??'').toLowerCase().includes(String(params.search).toLowerCase()));
  filtered.sort((a,b)=>a[key]==null?b[key]==null?a.id-b.id:1:b[key]==null?-1:(a[key]<b[key]?-1:a[key]>b[key]?1:0)*direction||a.id-b.id);
  const page=Number(params.page??1),limit=Number(params.limit??20);
  return {status:'Success',pagination:{total:filtered.length,page,limit,totalPages:Math.ceil(filtered.length/limit)},data:filtered.slice((page-1)*limit,page*limit).map(v=>({id:v.id,tiktok_video_id:v.video_id,caption:v.caption,cover_url:v.cover_url,duration:v.duration,posted_at:v.posted_at,views_count:v.views,likes_count:v.likes,comments_count:v.comments,shares_count:v.shares,favorites_count:v.favorites,engagement_rate:v.engagement}))};
 }
 if(endpoint==='calendar'){
  const year=Number(params.year??now.getUTCFullYear()),month=Number(params.month??now.getUTCMonth()+1),prefix=`${year}-${String(month).padStart(2,'0')}`;
  const videos=rows.filter(v=>v.posted_date?.startsWith(prefix)).sort((a,b)=>String(b.posted_at).localeCompare(String(a.posted_at))).map(v=>({...v,post_day:Number(v.posted_date.slice(-2)),post_time:new Date(new Date(v.posted_at).getTime()+7*3600000).toISOString().slice(11,16),engagement_rate:v.engagement}));
  return {status:'Success',data:{year,month,videos,summary:{totalVideos:videos.length,totalViews:total(videos,'views'),totalLikes:total(videos,'likes')}}};
 }
 if(endpoint==='best-time'){
  const groups=new Map<string,any[]>();for(const row of rows){if(!row.posted_at)continue;const date=new Date(new Date(row.posted_at).getTime()+7*3600000),key=`${date.getUTCDay()}:${date.getUTCHours()}`;groups.set(key,[...(groups.get(key)??[]),row]);}
  return {status:'Success',data:{recommendation:null,byDay:[],byHour:[],heatmap:[],slots:[...groups].map(([slot,values])=>({slot,videoCount:values.length,avgViews:average(values,'views')}))}};
 }
 if(endpoint==='channel'){
  const overview=await getOverview(username,days,query,now);if(!overview)return null;
  const top=[...rows].filter(v=>v.views!=null).sort((a,b)=>Number(b.views)-Number(a.views))[0];
  return {status:'Success',data:{profile:overview.profile,metrics:{totalVideosTracked:rows.length,totalViews:total(rows,'views'),totalLikes:total(rows,'likes'),totalComments:total(rows,'comments'),totalShares:total(rows,'shares'),avgViewsPerVideo:average(rows,'views'),avgEngagementRate:average(rows,'engagement')},topVideo:top?{tiktok_video_id:top.video_id,caption:top.caption,views_count:top.views,likes_count:top.likes,engagement_rate:top.engagement,posted_at:top.posted_at}:null}};
 }
 throw Error('UNSUPPORTED_SERVING_REPORT');
}
