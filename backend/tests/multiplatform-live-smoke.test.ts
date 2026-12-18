import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createFixture} from './helpers/multiplatformFixture';
import {importLegacyTikTok} from '../src/multiplatform/importTikTok';
import {createBudgetedClient} from '../src/multiplatform/liveRequestBudget';
import {runLiveTikTokSmoke} from '../src/multiplatform/liveSmoke';
import type {VerifiedStage} from '../src/multiplatform/stagingContext';

test('bounded TikWM runtime verifies returned values and cursor then rolls back using no extra requests',async()=>{
 const f=await createFixture();const directory=fs.mkdtempSync(path.join(os.tmpdir(),'live-smoke-test-'));
 try {
  await f.query(`UPDATE channels SET username='jjayallday'`);
  await importLegacyTikTok(f.query,{...f,dryRun:false});
  for(const table of ['channels','videos','channel_daily_stats','video_stats']) await f.query(`SELECT setval(pg_get_serial_sequence('public.${table}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${table}),0),1),EXISTS(SELECT 1 FROM public.${table}))`);
  const video=(id:string)=>({video_id:id,title:'sensitive_caption',cover:'sensitive_avatar',duration:5,create_time:Math.floor(Date.now()/1000)-600,play_count:100,digg_count:5,comment_count:2,share_count:1,collect_count:0});
  const client={get:async(url:string,config:any)=>({status:200,headers:{'x-ratelimit-requests-remaining':'99'},data:{code:0,data:url==='/user/info'?{user:{uniqueId:'jjayallday',nickname:'Sensitive display',avatarMedium:'sensitive_avatar'},stats:{followerCount:999,heartCount:1234,videoCount:3}}:{videos:config.params.cursor==='0'?[video('old'),video('live_fixture')]:[video('old'),video('recent')],cursor:config.params.cursor==='0'?'100':'200',hasMore:1}}})} as any;
  const budget=createBudgetedClient({stateFile:path.join(directory,'budget.json'),limit:3,host:'tiktok-scraper7.p.rapidapi.com',username:'jjayallday',apiKey:'FAKE-KEY',client,wait:async()=>{}});
  const stage={query:f.query,identity:{database:'tiktok_stage_fixture',port:55437,backupSha256:f.backupSha256},close:async()=>{}} as VerifiedStage;
  const report=await runLiveTikTokSmoke(f.query,stage,budget);
  assert.equal(report.status,'passed');assert.equal(report.requests.attempted,3);
  assert.equal(report.profileValuesMatch,true);assert.equal(report.publicationValuesMatch,true);
  assert.equal(report.cursorMatchesProvider,true);assert.equal(report.rollbackPassed,true);
  assert.equal(report.publicUnchangedDuringV2,true);assert.deepEqual(report.overviewPeriods,[7,30,90]);
  assert.equal(report.livePublicationsVerified,3);
  assert.equal(report.continuationTested,true);
  assert.equal((await f.query('SELECT writer FROM analytics_v2.writer_ownership')).rows[0].writer,'legacy');
  for(const forbidden of ['FAKE-KEY','sensitive_caption','sensitive_avatar','Sensitive display']) assert.equal(JSON.stringify(report).includes(forbidden),false);
 } finally {await f.pg.close();assert.equal(path.dirname(directory),os.tmpdir());fs.rmSync(directory,{recursive:true,force:true});}
});

test('an empty successful feed does not claim publication persistence was verified',async()=>{
 const f=await createFixture();const directory=fs.mkdtempSync(path.join(os.tmpdir(),'live-empty-test-'));
 try {
  await f.query(`UPDATE channels SET username='jjayallday'`);await importLegacyTikTok(f.query,{...f,dryRun:false});
  // The fixture uses explicit IDs; align its serial heads before the rollback protocol.
  for(const table of ['channels','videos','channel_daily_stats','video_stats']) await f.query(`SELECT setval(pg_get_serial_sequence('public.${table}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${table}),0),1),EXISTS(SELECT 1 FROM public.${table}))`);
  const client={get:async(url:string)=>({status:200,headers:{},data:{code:0,data:url==='/user/info'?{user:{uniqueId:'jjayallday'},stats:{followerCount:1,heartCount:2,videoCount:0}}:{videos:[],hasMore:0,cursor:'0'}}})} as any;
  const budget=createBudgetedClient({stateFile:path.join(directory,'budget.json'),limit:3,host:'tiktok-scraper7.p.rapidapi.com',username:'jjayallday',apiKey:'FAKE',client,wait:async()=>{}});
  const stage={query:f.query,identity:{database:'tiktok_stage_fixture',port:55437,backupSha256:f.backupSha256},close:async()=>{}} as VerifiedStage;
  const report=await runLiveTikTokSmoke(f.query,stage,budget);
  assert.equal(report.status,'failed');assert.equal(report.livePublicationsVerified,0);assert.equal(report.continuationTested,false);
 } finally {await f.pg.close();assert.equal(path.dirname(directory),os.tmpdir());fs.rmSync(directory,{recursive:true,force:true});}
});
