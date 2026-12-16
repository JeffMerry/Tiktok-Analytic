import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBudgetedClient} from '../src/multiplatform/liveRequestBudget';
import {TikwmProvider} from '../src/services/tiktokApi';

function fixture(handler?: (url:string, config:any)=>Promise<any>) {
 const dir=mkdtempSync(join(tmpdir(),'budget-')); let calls=0; let time=0;
 const options={stateFile:join(dir,'state.json'),limit:3 as const,host:'tiktok-scraper7.p.rapidapi.com',username:'jjayallday',apiKey:'secret-fixture',now:()=>time,wait:async(ms:number)=>{time+=ms;},client:{get:async(url:string,c:any)=>{calls++; return handler?handler(url,c):{status:200,headers:{},data:{data:{user:{secret:'body'}}}};}} as any};
 return {options, calls:()=>calls,time:()=>time,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}
const info={params:{unique_id:'jjayallday'}};
test('TikwmProvider contract accepts posts and preserves rate limit error code',async()=>{
 const f=fixture(async(url,c)=>{assert.equal(c.params.sort_type,0);return {status:200,headers:{},data:{code:0,data:{videos:[],has_more:false,cursor:'0'}}};});
 const rate=fixture(async()=>({status:429,headers:{},data:{}}));
 try{
  assert.deepEqual(await new TikwmProvider(createBudgetedClient(f.options).client).posts('jjayallday','0'),{videos:[],nextCursor:null});
  await assert.rejects(new TikwmProvider(createBudgetedClient(rate.options).client).profile('jjayallday'),(e:any)=>e.code==='UPSTREAM_RATE_LIMIT');
 }finally{f.cleanup();rate.cleanup();}
});
test('concurrent calls reserve only three requests with spacing and cannot restart',async()=>{
 const starts:number[]=[];const f=fixture(async()=>{starts.push(f.time());assert.equal(JSON.parse(readFileSync(f.options.stateFile,'utf8')).attempted,starts.length);return {status:200,headers:{},data:{data:{}}};});
 try { const b=createBudgetedClient(f.options);const r=await Promise.allSettled(Array.from({length:8},()=>b.client.get('/user/info',info)));
 assert.equal(r.filter(x=>x.status==='fulfilled').length,3);assert.equal(f.calls(),3);assert.equal(b.report().attempted,3);
 assert.deepEqual(starts,[0,2000,4000]);
 assert.throws(()=>createBudgetedClient(f.options),/state/i);assert.ok(!JSON.stringify(b.report()).includes('secret-fixture'));
 assert.ok(!readFileSync(f.options.stateFile,'utf8').includes('secret-fixture'));
 }finally{f.cleanup();}
});
test('zero remaining on successful response stops queued calls; valid posts reach approved host',async()=>{
 const f=fixture(async(url,c)=>{assert.equal(url,'/user/posts');assert.equal(c.baseURL,'https://tiktok-scraper7.p.rapidapi.com');assert.equal(c.maxContentLength,2097152);return {status:200,headers:{'X-RateLimit-Requests-Remaining':'0'},data:{data:{videos:[]}}};});
 try{const b=createBudgetedClient(f.options);const config={params:{unique_id:'jjayallday',count:30,sort_type:0,cursor:'0'}};const results=await Promise.allSettled([b.client.get('/user/posts',config),b.client.get('/user/posts',config)]);assert.equal(results[0].status,'fulfilled');assert.equal(results[1].status,'rejected');assert.equal(f.calls(),1);assert.equal(b.report().stopped,true);}finally{f.cleanup();}
});
test('invalid host, URL, parameters and config overrides never reach transport',async()=>{
 const f=fixture();try {
 assert.throws(()=>createBudgetedClient({...f.options,host:'evil.test'})); const b=createBudgetedClient(f.options);
 for(const [url,c] of [['https://evil.test/user/info',info],['/user/info',{params:{unique_id:'other'}}],['/user/posts',{params:{unique_id:'jjayallday',count:31,sort_type:0,cursor:'0'}}],['/user/info',{...info,maxRedirects:5}],['/user/info',{...info,baseURL:'https://evil.test'}],['/user/posts',{params:{unique_id:'jjayallday',count:30,sort_type:0,cursor:'x'.repeat(257)}}]] as any[]) await assert.rejects(b.client.get(url,c));
 assert.equal(f.calls(),0);assert.equal(b.report().attempted,0);
 }finally{f.cleanup();}
});
test('quota exhaustion stops calls and records only numeric quota and schema metadata',async()=>{
 const f=fixture(async(_u,c)=>{assert.equal(c.maxRedirects,0);assert.equal(c.proxy,false);assert.equal(c.timeout,15000);return {status:429,headers:{'x-ratelimit-requests-remaining':'0','retry-after':'2','x-ratelimit-secret':'secret-fixture'},data:{data:{user:'sensitive'}}};});
 try{const b=createBudgetedClient(f.options);await assert.rejects(b.client.get('/user/info',info),/ขีดจำกัด/);await assert.rejects(b.client.get('/user/info',info));assert.equal(f.calls(),1);const s=JSON.stringify(b.report());assert.ok(!s.includes('sensitive'));assert.ok(!s.includes('secret-fixture'));assert.equal(b.report().observations[0].quota['retry-after'],'2');}finally{f.cleanup();}
});
test('transport errors are sanitized and spent attempts survive failure',async()=>{
 const f=fixture(async()=>{throw {message:'secret-fixture',config:{headers:{key:'secret-fixture'}}};});try{const b=createBudgetedClient(f.options);await assert.rejects(b.client.get('/user/info',info),e=>!String(e).includes('secret-fixture'));assert.equal(b.report().attempted,1);assert.equal(b.report().observations[0].status,null);}finally{f.cleanup();}
});
