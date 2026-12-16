import {randomUUID} from 'crypto';
import type {AxiosInstance} from 'axios';
import type {DatabaseQuery} from '../config/db';
import {readSyncConfig} from '../services/syncConfig';
import {TikwmProvider} from '../services/tiktokApi';
import type {TikTokProvider,TikTokUserInfo,VideoPage,VideoSnapshot} from '../services/syncTypes';
import type {VerifiedStage} from './stagingContext';
import type {createBudgetedClient} from './liveRequestBudget';
import {createSyncRuntime} from './runtimeFactory';
import {completeStagedCutover,rollbackStagedRuntime} from './runtimeCutover';
import {assertRuntimeOverviewParity} from './cutover';
import {legacyFingerprints,verifyLegacyTikTok} from './verifyTikTok';

const ensure=(value:unknown,message:string)=>{if(!value)throw new Error(message);};
/** Ephemeral functional test only. Caller must destroy its disposable local cluster in finally. */
export async function runLiveTikTokSmoke(control:DatabaseQuery,worker:VerifiedStage,budget:ReturnType<typeof createBudgetedClient>) {
 const roots=(await control(`SELECT a.*,m.source_instance FROM analytics_v2.platform_accounts a
   JOIN analytics_v2.legacy_mappings m ON m.workspace_id=a.workspace_id AND m.target_id=a.id AND m.entity='channels'
   WHERE a.platform='tiktok'`)).rows;
 ensure(roots.length===1&&roots[0].current_handle==='jjayallday','Use one imported jjayallday account in a disposable verified stage');
 const account=roots[0];
 ensure((await verifyLegacyTikTok(control,account.source_instance)).passed,'Initial parity failed');
 const before=await legacyFingerprints(control);const policyVersion=randomUUID();
 await control(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference)
   VALUES($1,'tiktok_rapidapi','rapidapi_subscription_ephemeral_test',$2,'["sync","verify","rollback"]',1,now(),now(),$3)`,
   [policyVersion,'ephemeral-functional-'+policyVersion,'https://rapidapi.com/page/terms ; https://tikwmapi.com/terms ; user-authorized existing subscription functional test only; public terms specify no numerical retention; operator cap 1 day with immediate cluster destruction; no production retention approval']);
 const options={workspaceId:account.workspace_id,accountId:account.id,sourceInstance:account.source_instance,importPolicyVersion:account.policy_version,providerId:'tiktok_rapidapi'};
 ensure((await completeStagedCutover(control,options)).status==='v2','Local cutover did not complete');
 const initial=(await control(`SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1 AND provider='tiktok_rapidapi'`,[account.id])).rows[0]?.cursor??{};
 let missingDefaultedMetrics=0;
 const transport={get:async(url:string,config:any)=>{
  const response=await budget.client.get(url,config);
  if(url==='/user/posts'&&Array.isArray(response.data?.data?.videos)) for(const video of response.data.data.videos) {
   if(video.duration==null)missingDefaultedMetrics++;
   if(video.collect_count==null&&video.favorites==null)missingDefaultedMetrics++;
  }
  return response;
 }} as Pick<AxiosInstance,'get'>;
 const source=new TikwmProvider(transport);let profile:TikTokUserInfo|undefined;
 const pages:{cursor:string;page:VideoPage}[]=[];
 const provider:TikTokProvider={profile:async username=>{profile=await source.profile(username);return profile;},posts:async(username,cursor)=>{const page=await source.posts(username,cursor);pages.push({cursor,page});return page;}};
 const config=readSyncConfig({SYNC_SCHEDULER_MODE:'off',SYNC_OLDER_PAGES_PER_RUN:'1',SYNC_BACKFILL_PAGES_PER_RUN:'1',SYNC_REQUEST_DELAY_MS:'2000'});
 const runtime=createSyncRuntime({mode:'staging-v2',stage:worker,provider,config,workspaceId:account.workspace_id,providerId:'tiktok_rapidapi',policyVersion,accessBasis:'rapidapi_subscription_ephemeral_test'});
 const started=new Date();const result=await runtime.run('jjayallday','manual','rotating');
 ensure(result.run,'Live run was not acquired');const run=result.run!;
 const profileRows=(await control(`SELECT * FROM analytics_v2.account_observations WHERE ingestion_run_id=$1`,[run.id])).rows;
 const metadata=(await control('SELECT * FROM analytics_v2.platform_accounts WHERE id=$1',[account.id])).rows[0];
 const profileValuesMatch=!!profile&&profileRows.length===1&&String(profileRows[0].audience_count)===String(profile.followers)
  &&String(profileRows[0].likes_count)===String(profile.likes)&&String(profileRows[0].publications_count)===String(profile.videoCount)
  &&metadata.display_name===profile.displayName&&metadata.avatar_url===profile.avatarUrl&&metadata.is_verified===profile.isVerified;
 const expected=new Map<string,VideoSnapshot>();for(const {page} of pages)for(const video of page.videos)if(!expected.has(video.videoId))expected.set(video.videoId,video);
 const observations=(await control(`SELECT o.*,p.external_publication_id,p.description,p.thumbnail_url,p.published_at,p.duration_ms
   FROM analytics_v2.publication_observations o JOIN analytics_v2.publications p ON p.id=o.publication_id WHERE o.ingestion_run_id=$1`,[run.id])).rows;
 let publicationValuesMatch=observations.length===expected.size;
 for(const row of observations) {
  const video=expected.get(row.external_publication_id);
  if(!video||row.description!==video.caption||row.thumbnail_url!==video.coverUrl||new Date(row.published_at).getTime()!==video.postedAt.getTime()||String(row.duration_ms)!==(BigInt(video.duration)*1000n).toString()) {publicationValuesMatch=false;continue;}
  for(const [key,value] of Object.entries({views_count:video.views,likes_count:video.likes,comments_count:video.comments,shares_count:video.shares,saves_count:video.favorites})) if(String(row[key])!==String(value)||row.metric_status[key]!=='exact')publicationValuesMatch=false;
 }
 const timesAndRetentionMatch=[...profileRows,...observations].every(row=>row.source_provider==='tiktok_rapidapi'&&row.policy_version===policyVersion&&new Date(row.fetched_at).getTime()>=started.getTime()&&new Date(row.observed_at).getTime()===new Date(row.fetched_at).getTime()&&new Date(row.expires_at).getTime()-new Date(row.fetched_at).getTime()===86400000);
 const current=(await control(`SELECT cursor FROM analytics_v2.account_sync_state WHERE account_id=$1 AND provider='tiktok_rapidapi'`,[account.id])).rows[0]?.cursor??{};
 const latest=pages[0]?.page;
 const expectedCursor=pages.length>1?pages.at(-1)!.page.nextCursor:latest?.nextCursor===null?null:initial.older_cursor??(latest&&new Date(initial.older_due_at??0).getTime()<=started.getTime()?latest.nextCursor:null);
 const cursorMatchesProvider=(current.older_cursor??null)===expectedCursor;
 const publicUnchangedDuringV2=JSON.stringify(before)===JSON.stringify(await legacyFingerprints(control));
 ensure((await rollbackStagedRuntime(control,options)).status==='legacy','Local rollback did not complete');
 await assertRuntimeOverviewParity(control,account.id,'jjayallday');
 const afterReplay=await legacyFingerprints(control);
 ensure((await rollbackStagedRuntime(control,options)).alreadyComplete,'Repeated rollback was not idempotent');
 const replayIdempotent=JSON.stringify(afterReplay)===JSON.stringify(await legacyFingerprints(control));
 const requests=budget.report();
 const continuationTested=pages.length===2;
 const paginationCoverage=latest?.nextCursor?continuationTested:pages.length===1;
 const passed=run.status==='succeeded'&&profileValuesMatch&&publicationValuesMatch&&observations.length>0&&paginationCoverage&&timesAndRetentionMatch&&cursorMatchesProvider&&publicUnchangedDuringV2&&replayIdempotent&&missingDefaultedMetrics===0&&requests.attempted<=3;
 // No returned counter values, caption/URL/ID payloads or credentials enter the durable report.
 return {status:passed?'passed':'failed',syncStatus:run.status,errorCode:run.error_code,requests,schedulerMode:'off',
  profileValuesMatch,publicationValuesMatch,timesAndRetentionMatch,cursorMatchesProvider,publicUnchangedDuringV2,
  livePublicationsVerified:observations.length,successfulPages:pages.length,missingDefaultedMetrics,continuationTested,paginationCoverage,
  rollbackPassed:true,replayIdempotent,overviewPeriods:[7,30,90],productionDatabaseWrites:0,
  policyReview:{scope:'ephemeral_functional_test_only',productionRetentionApproved:false,providerNumericalRetentionFound:false,operatorMaximumDays:1,cleanupRequired:true}};
}
