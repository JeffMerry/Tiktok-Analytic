import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type {Server} from 'http';
import type {DatabaseQuery} from '../src/config/db';
import {createLegacyAnalyticsRouter} from '../src/routes/analytics';
test('bound legacy image lookup includes username in both branches without global fallback',async()=>{
 const calls:{sql:string;params?:unknown[]}[]=[];
 const query=(async(sql:string,params?:unknown[])=>{calls.push({sql,params});return {rows:[]};}) as DatabaseQuery;
 const app=express();app.use(createLegacyAnalyticsRouter(query,{boundUsername:'selected',refreshAllowed:false,limiter:{consume:async()=>({allowed:true,retryAfter:1,remaining:1})}}));
 const server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try {
  const address=server.address();assert.ok(address&&typeof address!=='string');const url='https://p16.tiktokcdn.com/other-account-avatar';
  const response=await fetch(`http://127.0.0.1:${address.port}/proxy-image?url=${encodeURIComponent(url)}`);
  assert.equal(response.status,404);assert.equal(calls.length,1);assert.deepEqual(calls[0].params,[url,'selected']);
  assert.match(calls[0].sql,/v.cover_url=\$1 AND c.username=\$2/);assert.match(calls[0].sql,/avatar_url=\$1 AND username=\$2/);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
