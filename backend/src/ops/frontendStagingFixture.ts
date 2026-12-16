import fs from 'fs';
import path from 'path';
import {randomUUID} from 'crypto';
import {openVerifiedStage} from '../multiplatform/stagingContext';
import {resolveStagePaths} from '../multiplatform/stagingPaths';
import {completeStagedCutover} from '../multiplatform/runtimeCutover';
import {legacyFingerprints} from '../multiplatform/verifyTikTok';
import {createDataRuntime} from './dataRuntime';
import {createApplication} from '../app';
import {readSecurityConfig} from '../services/security';
import type {TikTokProvider} from '../services/syncTypes';

const cleanups: (()=>Promise<void>)[]=[];
 process.once('SIGINT',()=>void cleanup());
 process.once('SIGTERM',()=>void cleanup());let closing=false;
async function cleanup() {
 if(closing)return;closing=true;
 for(const close of [...cleanups].reverse())await close().catch(()=>{});
}
async function main() {
 const root=path.resolve(__dirname,'../../..'),runId=process.env.STAGING_RUN_ID;
 if(!runId || !runId.startsWith('frontend-serving-'))throw Error('Dedicated frontend staging run required');
 const paths=resolveStagePaths(root,runId),control=await openVerifiedStage(root);
 cleanups.push(()=>control.close());
 if(control.identity.port!==55439)throw Error('Frontend fixture requires owned port 55439');
 const rows=(await control.query(`SELECT a.*,m.source_instance,m.legacy_id FROM analytics_v2.platform_accounts a JOIN analytics_v2.legacy_mappings m ON m.workspace_id=a.workspace_id AND m.target_id=a.id AND m.entity='channels' WHERE a.platform='tiktok'`)).rows;
 if(rows.length!==1)throw Error('Exactly one imported account required');
 const account=rows[0],profile=(await control.query('SELECT * FROM channel_daily_stats WHERE channel_id=$1 ORDER BY record_date DESC,fetched_at DESC,id DESC LIMIT 1',[account.legacy_id])).rows[0];
 const before=await legacyFingerprints(control.query),policy=randomUUID(),suffix=randomUUID();
 const fixtureFile=path.join(paths.runRoot,'frontend-runtime.json');
 if(fs.existsSync(fixtureFile))throw Error('Fixture already initialized; restore a fresh run');
 await control.query(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference) VALUES($1,'tiktok_rapidapi','synthetic',$2,'["sync","verify"]',30,now()-interval '1 minute',now(),'Local frontend synthetic validation only')`,[policy,suffix]);
 const cutover=await completeStagedCutover(control.query,{workspaceId:account.workspace_id,accountId:account.id,sourceInstance:account.source_instance,importPolicyVersion:account.policy_version,providerId:'tiktok_rapidapi'});
 if(cutover.status!=='v2')throw Error('Cutover failed');
 let calls=0;
 const ids=[`frontend_precision_${suffix}`,`frontend_unknown_${suffix}`];
 const provider:TikTokProvider={profile:async()=>{calls++;return {username:account.current_handle,displayName:'Staging V2 Fixture',avatarUrl:'',isVerified:false,followers:Number(profile.followers)+1,likes:Number(profile.total_likes)+1,videoCount:Number(profile.video_count)+2};},posts:async()=>{calls++;return {videos:ids.map((videoId,index)=>({videoId,caption:index?'STAGING missing metrics':'STAGING exact BIGINT',coverUrl:'',duration:12,postedAt:new Date(Date.now()-86400000),views:123,likes:10,comments:2,shares:1,favorites:0})),nextCursor:null};}};
 const runtime=await createDataRuntime({env:{...process.env,SYNC_WRITER_MODE:'staging-v2',DATA_READER_MODE:'staging-v2',SYNC_SCHEDULER_MODE:'off',SYNC_REQUEST_DELAY_MS:'0',SYNC_WORKSPACE_ID:account.workspace_id,SYNC_ACCOUNT_ID:account.id,SYNC_PROVIDER_ID:'tiktok_rapidapi',SYNC_POLICY_VERSION:policy,SYNC_ACCESS_BASIS:'synthetic'},provider,openStage:()=>openVerifiedStage(root)});
 cleanups.push(()=>runtime.close());
 const result=await runtime.sync.run(account.current_handle,'manual','latest');
 if(result.run?.status!=='succeeded')throw Error('Synthetic sync failed');
 await control.query(`UPDATE analytics_v2.publication_observations SET views_count=9007199254740993 WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id=$1 AND account_id=$2)`,[ids[0],account.id]);
 await control.query(`UPDATE analytics_v2.publication_observations SET views_count=NULL,likes_count=NULL,comments_count=NULL,shares_count=NULL,saves_count=NULL,metric_status='{"views_count":"not_returned","likes_count":"not_returned","comments_count":"not_returned","shares_count":"not_returned","saves_count":"not_returned"}' WHERE publication_id=(SELECT id FROM analytics_v2.publications WHERE external_publication_id=$1 AND account_id=$2)`,[ids[1],account.id]);
 // Keep the browser drill entirely offline: suppress restored remote image metadata in this copy.
 await control.query('UPDATE analytics_v2.platform_accounts SET avatar_url=NULL WHERE id=$1',[account.id]);
 await control.query('UPDATE analytics_v2.publications SET thumbnail_url=NULL WHERE account_id=$1',[account.id]);
 if(JSON.stringify(before)!==JSON.stringify(await legacyFingerprints(control.query)))throw Error('Legacy business data changed');
 const token=randomUUID()+randomUUID();
 const server=createApplication(runtime,readSecurityConfig({SYNC_API_TOKEN:token})).listen(5002,'127.0.0.1');
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 fs.writeFileSync(fixtureFile,JSON.stringify({token,apiBaseUrl:'http://127.0.0.1:5002/api',accountId:account.id,workspaceId:account.workspace_id,policy,fixtureIds:ids,syntheticCalls:calls,upstreamRequests:0,legacyUnchanged:true},null,2));
 console.log('Frontend fixture ready: loopback API 5002, staging PostgreSQL 55439, synthetic provider only');
 let closing=false;
 const close=async()=>{if(closing)return;closing=true;server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await runtime.close();await control.close();process.exitCode=0;};
 process.once('SIGINT',()=>void close());process.once('SIGTERM',()=>void close());
}
if(require.main===module)void main().catch(async()=>{await cleanup();console.error('Frontend staging fixture failed; inspect only its isolated local artifacts');process.exitCode=1;});
