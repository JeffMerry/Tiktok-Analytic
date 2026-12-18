import {test} from 'node:test';import assert from 'node:assert/strict';
import {handleStagingRequest} from '../../frontend/lib/staging-proxy';
process.env.NEXT_PUBLIC_DATA_MODE='staging-serving';
const {assertV2,videoPageData}=require('../../frontend/src/services/api');
const epoch='11111111-1111-4111-8111-111111111111';
const env={NEXT_PUBLIC_DATA_MODE:'staging-serving',STAGING_SERVING_ENABLED:'true',STAGING_FRONTEND_ENABLED:'true',STAGING_API_TOKEN:'x'.repeat(40)};
const state=(mode:'legacy'|'v2')=>({mode,epoch,readOnly:mode==='legacy'});
const request=()=>new Request('http://localhost:3000/api/staging/analytics/videos/demo');
test('explicit serving frontend accepts tagged contracts without replacing UUIDs or unknown metrics',()=>{
 const legacy={apiVersion:1,serving:state('legacy'),data:[{id:7,tiktok_video_id:'legacy',views_count:null}],pagination:{total:1,page:1,totalPages:1}};
 assertV2(legacy);assert.equal(videoPageData(legacy).data[0].id,7);assert.equal(videoPageData(legacy).data[0].views_count,null);
 const v2={apiVersion:2,serving:state('v2'),data:{data:[{id:epoch,video_id:'new',caption:null,cover_url:null,duration:null,posted_at:null,latest:{views:'9007199254740993',likes:null,comments:null,shares:null}}],pagination:{total:1,page:1,totalPages:1}}};
 assert.equal(videoPageData(v2).data[0].id,epoch);assert.equal(videoPageData(v2).data[0].views_count,'9007199254740993');
 for(const bad of [{apiVersion:1},{...legacy,serving:state('v2')},{...legacy,serving:{...state('legacy'),readOnly:false}}])assert.throws(()=>assertV2(bad));
});
test('serving proxy routes once through explicit selector, preserving private token and failing closed on paused state',async()=>{
 const calls:string[]=[];
 const transport=(async(url:any)=>{calls.push(String(url));return calls.length===1?Response.json({status:'OK',dataMode:'staging-v2',schedulerMode:'off',servingEnabled:true}):Response.json({apiVersion:1,serving:state('legacy'),status:'Success',data:[]});}) as typeof fetch;
 const result=await handleStagingRequest(request(),['analytics','videos','demo'],{env,fetch:transport});assert.equal(result.status,200);assert.equal(calls[1],'http://127.0.0.1:5001/api/serving/analytics/videos/demo');
 assert.ok(!(await result.text()).includes(env.STAGING_API_TOKEN));
 for(const [gate,backend] of [[false,false],[true,false],[true,true]]){
  let requests=0;const response=await handleStagingRequest(request(),['analytics','videos','demo'],{env:{...env,STAGING_SERVING_ENABLED:gate?'true':'false'},fetch:(async()=>{requests++;return requests===1?Response.json({status:'OK',dataMode:'staging-v2',schedulerMode:'off',servingEnabled:backend}):new Response('paused',{status:503});}) as typeof fetch});
  assert.equal(response.status,503);assert.equal(requests,gate?backend?2:1:0);
 }
});
