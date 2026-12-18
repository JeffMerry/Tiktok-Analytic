import { randomUUID } from 'crypto';
import type { DatabaseQuery } from '../config/db';
import { TikTokWriter, transaction } from './tiktokWriter';
import {archiveObservationMapping} from './reconcileLegacyTail';
import {getOverview} from '../services/overviewModel';
import {readV2TikTokOverview} from './readTikTokOverview';
import {assessLegacyReplay} from '../ops/legacyReplayCompatibility';
import {guardLegacySequences} from '../ops/legacySequences';
import {publishStagedServing} from '../ops/stagedServingState';

// These APIs coordinate isolated fixtures only. Production legacy acceptance is not wired.
export async function freezeAndCheckpoint(q:DatabaseQuery,w:string,a:string,username:string) {
 await q(`UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE workspace_id=$1 AND account_id=$2 AND writer='legacy'`,[w,a]);
 return transaction(q,async()=>{
  const o=(await q(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[w,a])).rows[0];
  if(!o || o.writer!=='paused') throw new Error('Acceptance must be frozen');
  if(o.lease_expires_at && new Date(o.lease_expires_at)>new Date() || (await q(`SELECT username FROM public.channel_sync_state WHERE username=$1 AND lease_expires_at>clock_timestamp() FOR UPDATE`,[username])).rows.length) throw new Error('Lease still active; retry after drain');
  const checkpoint:Record<string,unknown>={};
  for(const t of ['channels','videos','channel_daily_stats','video_stats']) checkpoint[t]=(await q(`SELECT COALESCE(max(id),0)::text AS id FROM public.${t}`)).rows[0].id;
  checkpoint.cursor=(await q('SELECT older_cursor FROM public.channel_sync_state WHERE username=$1',[username])).rows[0]?.older_cursor??null;
  await q(`UPDATE analytics_v2.writer_ownership SET writer='v2',checkpoint=$3::jsonb,lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[w,a,JSON.stringify(checkpoint)]);
  return checkpoint;
 });
}
export async function rollbackFixture(q:DatabaseQuery,w:string,a:string,source:string) {
 if(!source.startsWith('cutover-fixture:')) throw new Error('Fixture namespace required');
 return replayAccount(q,w,a,source,true);
}
/** Caller must freeze/drain the verified staging runtime before replay. */
export async function replayStagedAccount(q:DatabaseQuery,w:string,a:string,source:string) {
 return replayAccount(q,w,a,source,false);
}
async function replayAccount(q:DatabaseQuery,w:string,a:string,source:string,fixtureOnly:boolean) {
 return transaction(q,async()=>{
  const o=(await q(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[w,a])).rows[0];
  const account=(await q(`SELECT * FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2 AND platform='tiktok'`,[w,a])).rows[0];
  if(!o || !account) throw new Error('Fixture ownership required');
  const unknown=(await q(`SELECT id FROM analytics_v2.ingestion_runs WHERE workspace_id=$1 AND account_id=$2 AND mode<>'legacy_import' AND status<>'running' AND (pages_processed IS NULL OR sweep_completed IS NULL OR profile_saved IS NULL OR videos_processed IS NULL) LIMIT 1`,[w,a])).rows.length;
  if(unknown) throw new Error('LEGACY_REPLAY_PROGRESS_UNKNOWN');
  if(fixtureOnly ? !account.current_handle?.startsWith('cutover_fixture_') : o.writer!=='paused' || o.checkpoint?.stage_only!==true || o.checkpoint?.source_instance!==source) throw new Error('Staged rollback scope mismatch');
  if(o.lease_expires_at && new Date(o.lease_expires_at)>new Date()) throw new Error('V2 lease still active');
  const compatible=await assessLegacyReplay(q,{workspaceId:w,accountId:a,sourceInstance:source,providerId:o.provider??undefined});
  if(!compatible.ready)throw new Error('LEGACY_REPLAY_BLOCKED:'+compatible.blockedBy.join(','));
  await guardLegacySequences(q);
  await q(`UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE workspace_id=$1 AND account_id=$2`,[w,a]);
  const mapped=async(e:string,id:string)=>(await q(`SELECT legacy_id FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND source_instance=$2 AND entity=$3 AND target_id=$4`,[w,source,e,id])).rows[0]?.legacy_id;
  const remember=async(e:string,id:unknown,target:string)=>q(`INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint)
    SELECT $1,$2,$3,$4::text,$5,md5(row_to_json(s)::text) FROM public.${e} s WHERE s.id=($4::text)::integer`,[w,source,e,String(id),target]);
  const channel=await mapped('channels',a); if(!channel) throw new Error('Missing fixture channel mapping');
  await q(`UPDATE public.channels SET display_name=$2,avatar_url=$3,is_verified=$4 WHERE id=$1`,[channel,account.display_name,account.avatar_url,account.is_verified]);
  for(const p of (await q(`SELECT * FROM analytics_v2.publications WHERE workspace_id=$1 AND account_id=$2 ORDER BY id`,[w,a])).rows) {
   const existingVideo=await mapped('videos',p.id);
   if(existingVideo) {
    await q(`UPDATE public.videos SET caption=$2,duration=$3,cover_url=$4,posted_at=$5,created_at=$6 WHERE id=$1`,[existingVideo,p.description,p.duration_ms===null?null:Number(p.duration_ms)/1000,p.thumbnail_url,p.published_at,p.created_at]);
    continue;
   }
   const s=(await q(`INSERT INTO public.videos(channel_id,video_id,caption,duration,cover_url,posted_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[channel,p.external_publication_id,p.description,p.duration_ms===null?null:Number(p.duration_ms)/1000,p.thumbnail_url,p.published_at,p.created_at])).rows[0];
   await remember('videos',s.id,p.id);
  }
  // Legacy stores one profile per day. Keep all v2 history, replay only each day's latest profile.
  for(const s of (await q(`SELECT DISTINCT ON(record_date) * FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2 ORDER BY record_date,observed_at DESC,fetched_at DESC,id DESC`,[w,a])).rows) {
   if(await mapped('channel_daily_stats',s.id)) continue;
   const old=(await q(`SELECT m.* FROM analytics_v2.legacy_mappings m JOIN public.channel_daily_stats d ON d.id::text=m.legacy_id WHERE m.workspace_id=$1 AND m.source_instance=$2 AND m.entity='channel_daily_stats' AND d.channel_id=$3 AND d.record_date=$4`,[w,source,channel,s.record_date])).rows[0];
   if(old) await archiveObservationMapping(q,{workspaceId:w,sourceInstance:source,entity:'channel_daily_stats',legacyId:old.legacy_id,targetId:old.target_id,sourceFingerprint:old.source_fingerprint});
   const r=(await q(`INSERT INTO public.channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(channel_id,record_date) DO UPDATE SET followers=$2,total_likes=$3,video_count=$4,fetched_at=$6 RETURNING id`,[channel,s.audience_count,s.likes_count,s.publications_count,s.record_date,s.fetched_at])).rows[0];
   await q(`INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint)
     SELECT $1,$2,'channel_daily_stats',$3::text,$4,md5(row_to_json(s)::text) FROM public.channel_daily_stats s WHERE s.id=($3::text)::integer ON CONFLICT(source_instance,entity,legacy_id)
     DO UPDATE SET target_id=EXCLUDED.target_id,source_fingerprint=EXCLUDED.source_fingerprint`,[w,source,String(r.id),s.id]);
  }
  for(const s of (await q(`SELECT * FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2 AND run_mode<>'legacy_import' ORDER BY observed_at,id`,[w,a])).rows) {
   if(await mapped('video_stats',s.id)) continue;
   const r=(await q(`INSERT INTO public.video_stats(video_id,views,likes,comments,shares,favorites,fetched_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[await mapped('videos',s.publication_id),s.views_count,s.likes_count,s.comments_count,s.shares_count,s.saves_count,s.fetched_at])).rows[0];
   await remember('video_stats',r.id,s.id);
  }
  const syncState=(await q(`SELECT cursor->>'older_cursor' AS cursor,last_success_at,cursor->>'older_due_at' AS older_due_at,
    cursor->>'last_sweep_completed_at' AS last_sweep_completed_at,cursor->>'last_daily_sync_date' AS last_daily_sync_date
    FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 AND provider=$3`,[w,a,o.provider])).rows[0];
  const cursor=syncState ? syncState.cursor : o.checkpoint.cursor;
  await q(`INSERT INTO public.channel_sync_state(username,older_cursor,older_due_at,last_successful_at,last_sweep_completed_at,last_daily_sync_date)
    VALUES($1,$2,COALESCE($3::timestamptz,clock_timestamp()),$4,$5,$6)
    ON CONFLICT(username) DO UPDATE SET older_cursor=$2,active_run_id=NULL,lease_expires_at=NULL,
      older_due_at=COALESCE($3::timestamptz,channel_sync_state.older_due_at),last_successful_at=COALESCE($4::timestamptz,channel_sync_state.last_successful_at),
      last_sweep_completed_at=COALESCE($5::timestamptz,channel_sync_state.last_sweep_completed_at),last_daily_sync_date=COALESCE($6::date,channel_sync_state.last_daily_sync_date)`,
    [account.current_handle,cursor,syncState?.older_due_at??null,syncState?.last_success_at??null,syncState?.last_sweep_completed_at??null,syncState?.last_daily_sync_date??null]);
  if(!fixtureOnly) await q(`INSERT INTO public.sync_runs(id,username,source,mode,status,report_date,started_at,finished_at,profile_saved,videos_processed,pages_processed,api_requests,sweep_completed,error_code,error_message)
    SELECT r.id,$3,r.source,CASE r.mode WHEN 'refresh' THEN 'latest' WHEN 'backfill' THEN 'backfill' ELSE 'rotating' END,
      CASE r.status WHEN 'success' THEN 'succeeded' WHEN 'cancelled' THEN 'failed' ELSE r.status END,
      (r.started_at AT TIME ZONE 'Asia/Bangkok')::date,r.started_at,r.finished_at,
      r.profile_saved,r.videos_processed::integer,r.pages_processed,r.request_count::integer,
      r.sweep_completed,r.error_code,r.error_message_safe
    FROM analytics_v2.ingestion_runs r LEFT JOIN analytics_v2.account_sync_state s ON s.workspace_id=r.workspace_id AND s.account_id=r.account_id AND s.provider=r.provider
    WHERE r.workspace_id=$1 AND r.account_id=$2 AND r.mode<>'legacy_import' AND r.status<>'running' AND r.source IN('manual','cron','scheduler','backfill') ON CONFLICT(id) DO NOTHING`,[w,a,account.current_handle]);
  // Metadata may have been refreshed while v2 owned the account. Refresh the source fingerprints too.
  for(const entity of ['channels','videos']) await q(`UPDATE analytics_v2.legacy_mappings m SET source_fingerprint=md5(row_to_json(s)::text) FROM public.${entity} s WHERE m.workspace_id=$1 AND m.source_instance=$2 AND m.entity=$3 AND m.legacy_id=s.id::text AND ${entity==='channels'?'s.id':'s.channel_id'}=$4`,[w,source,entity,channel]);
  await assertFixtureParity(q,w,a,source);
  if(!fixtureOnly) await assertRuntimeOverviewParity(q,a,account.current_handle);
  await q(`UPDATE analytics_v2.writer_ownership SET writer='legacy',lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[w,a]);
  if(!fixtureOnly&&o.checkpoint?.serving)await publishStagedServing(q,{workspaceId:w,accountId:a,sourceInstance:source},'legacy');
 });
}
export async function assertRuntimeOverviewParity(q:DatabaseQuery,accountId:string,username:string,now=new Date()) {
 for(const days of [7,30,90]) {
  if(JSON.stringify(await getOverview(username,days,q,now))!==JSON.stringify(await readV2TikTokOverview(q,accountId,days,now))) throw new Error(`Runtime Overview parity failed: ${days} days`);
 }
}
export async function assertFixtureParity(q:DatabaseQuery,w:string,a:string,source:string) {
 for(const [entity,target,checks] of [
 ['channels','platform_accounts','s.username IS DISTINCT FROM t.current_handle OR s.display_name IS DISTINCT FROM t.display_name OR s.avatar_url IS DISTINCT FROM t.avatar_url OR s.is_verified IS DISTINCT FROM t.is_verified'],
 ['videos','publications','s.video_id IS DISTINCT FROM t.external_publication_id OR s.caption IS DISTINCT FROM t.description OR s.duration::bigint*1000 IS DISTINCT FROM t.duration_ms OR s.cover_url IS DISTINCT FROM t.thumbnail_url OR s.posted_at IS DISTINCT FROM t.published_at'],
 ['channel_daily_stats','account_observations','s.followers::bigint IS DISTINCT FROM t.audience_count OR s.total_likes::bigint IS DISTINCT FROM t.likes_count OR s.video_count::bigint IS DISTINCT FROM t.publications_count OR s.record_date IS DISTINCT FROM t.record_date OR s.fetched_at IS DISTINCT FROM t.fetched_at'],
 ['video_stats','publication_observations','s.views::bigint IS DISTINCT FROM t.views_count OR s.likes::bigint IS DISTINCT FROM t.likes_count OR s.comments::bigint IS DISTINCT FROM t.comments_count OR s.shares::bigint IS DISTINCT FROM t.shares_count OR s.favorites::bigint IS DISTINCT FROM t.saves_count OR s.fetched_at IS DISTINCT FROM t.fetched_at']]) {
  if((await q(`SELECT count(*)::int AS n FROM analytics_v2.legacy_mappings m LEFT JOIN public.${entity} s ON s.id::text=m.legacy_id LEFT JOIN analytics_v2.${target} t ON t.id=m.target_id WHERE m.workspace_id=$1 AND m.source_instance=$2 AND m.entity=$3 AND (s.id IS NULL OR t.id IS NULL OR ${checks})`,[w,source,entity])).rows[0].n) throw new Error('Replay parity mismatch: '+entity);
  if((await q(`SELECT count(*)::int AS n FROM analytics_v2.${target} t WHERE t.workspace_id=$1 AND t.${entity==='channels'?'id':'account_id'}=$2
    ${entity==='channel_daily_stats' ? `AND t.id IN(SELECT DISTINCT ON(record_date) id FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2 ORDER BY record_date,observed_at DESC,fetched_at DESC,id DESC)` : ''}
    ${entity==='video_stats' ? `AND NOT EXISTS(SELECT 1 FROM analytics_v2.legacy_observation_revisions h WHERE h.workspace_id=t.workspace_id AND h.source_instance=$3 AND h.publication_observation_id=t.id)` : ''}
    AND NOT EXISTS(SELECT 1 FROM analytics_v2.legacy_mappings m WHERE m.source_instance=$3 AND m.entity=$4 AND m.target_id=t.id)`,[w,a,source,entity])).rows[0].n) throw new Error('Replay rows missing: '+entity);
 }
}
/** Pinned exclusive staging connection required; synthetic provider only. */
export async function runCutoverRehearsal(q:DatabaseQuery) {
 const suffix=randomUUID().replaceAll('-',''), source='cutover-fixture:'+suffix, username='cutover_fixture_'+suffix;
 const workspaceId=randomUUID(),creatorId=randomUUID(),accountId=randomUUID(),policyVersion=randomUUID();
 await transaction(q,async()=>{
  await q(`INSERT INTO analytics_v2.workspaces(id,name) VALUES($1,'Cutover fixture')`,[workspaceId]);
  await q(`INSERT INTO analytics_v2.creators(id,workspace_id,display_name) VALUES($1,$2,'Fixture')`,[creatorId,workspaceId]);
  await q(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference) VALUES($1,'fixture','synthetic',$2,'["sync"]',30,now(),now(),'Synthetic staging fixture only')`,[policyVersion,suffix]);
  await q(`INSERT INTO analytics_v2.platform_accounts(id,workspace_id,creator_id,platform,current_handle,identity_status) VALUES($1,$2,$3,'tiktok',$4,'handle_only')`,[accountId,workspaceId,creatorId,username]);
  // Existing imports may have explicit IDs; advance sequences before creating synthetic public rows.
  for(const t of ['channels','videos','channel_daily_stats','video_stats']) await q(`SELECT setval(pg_get_serial_sequence('public.${t}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${t}),0),1),EXISTS(SELECT 1 FROM public.${t}))`);
  const ch=(await q(`INSERT INTO public.channels(username) VALUES($1) RETURNING id`,[username])).rows[0];
  await q(`INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,$2,'channels',$3,$4,'fixture')`,[workspaceId,source,String(ch.id),accountId]);
  await q(`INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy')`,[workspaceId,accountId]);
 });
 const checkpoint=await freezeAndCheckpoint(q,workspaceId,accountId,username);
 const writer=new TikTokWriter(q),context=await writer.acquire({workspaceId,accountId,provider:'fixture',accessBasis:'synthetic',policyVersion});
 await writer.saveProfile(context,{username,displayName:'Synthetic fixture',avatarUrl:'',isVerified:false,followers:21,likes:34,videoCount:1});
 const page={videos:[{videoId:'cutover_'+suffix,caption:'Synthetic',coverUrl:'',duration:5,postedAt:new Date('2026-12-01T00:00:00Z'),views:55,likes:8,comments:3,shares:2,favorites:1}],nextCursor:'fixture-next'};
 await writer.commitPage(context,page,'first'); await writer.commitPage(context,page,'first'); await writer.finish(context,'success');
 await rollbackFixture(q,workspaceId,accountId,source);
 const counts=async()=>(await q(`SELECT count(*)::int AS n FROM analytics_v2.legacy_mappings WHERE source_instance=$1`,[source])).rows[0].n;
 const before=await counts(); await rollbackFixture(q,workspaceId,accountId,source); if(before!==await counts()) throw new Error('Replay duplicated rows');
 return {status:'passed',sourceInstance:source,workspaceId,accountId,checkpoint,replayPasses:2,mappedRows:before,dailyProfileReplay:'latest_snapshot_per_Bangkok_day',productionWriterWired:false};
}
