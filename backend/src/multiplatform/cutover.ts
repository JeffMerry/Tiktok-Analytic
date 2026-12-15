import { randomUUID } from 'crypto';
import type { DatabaseQuery } from '../config/db';
import { TikTokWriter, transaction } from './tiktokWriter';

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
 return transaction(q,async()=>{
  const o=(await q(`SELECT * FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE`,[w,a])).rows[0];
  const account=(await q(`SELECT * FROM analytics_v2.platform_accounts WHERE workspace_id=$1 AND id=$2 AND current_handle LIKE 'cutover_fixture_%'`,[w,a])).rows[0];
  if(!o || !account) throw new Error('Fixture ownership required');
  if(o.lease_expires_at && new Date(o.lease_expires_at)>new Date()) throw new Error('V2 lease still active');
  await q(`UPDATE analytics_v2.writer_ownership SET writer='paused' WHERE workspace_id=$1 AND account_id=$2`,[w,a]);
  const mapped=async(e:string,id:string)=>(await q(`SELECT legacy_id FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND source_instance=$2 AND entity=$3 AND target_id=$4`,[w,source,e,id])).rows[0]?.legacy_id;
  const remember=async(e:string,id:unknown,target:string)=>q(`INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,$2,$3,$4,$5,'replay-v1')`,[w,source,e,String(id),target]);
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
  for(const s of (await q(`SELECT DISTINCT ON(record_date) * FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2 AND run_mode='sync' ORDER BY record_date,observed_at DESC,id DESC`,[w,a])).rows) {
   if(await mapped('channel_daily_stats',s.id)) continue;
   const r=(await q(`INSERT INTO public.channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(channel_id,record_date) DO UPDATE SET followers=$2,total_likes=$3,video_count=$4,fetched_at=$6 RETURNING id`,[channel,s.audience_count,s.likes_count,s.publications_count,s.record_date,s.fetched_at])).rows[0];
   await q(`INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint)
     VALUES($1,$2,'channel_daily_stats',$3,$4,'replay-v1') ON CONFLICT(source_instance,entity,legacy_id)
     DO UPDATE SET target_id=EXCLUDED.target_id,source_fingerprint=EXCLUDED.source_fingerprint`,[w,source,String(r.id),s.id]);
  }
  for(const s of (await q(`SELECT * FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2 AND run_mode='sync' ORDER BY observed_at,id`,[w,a])).rows) {
   if(await mapped('video_stats',s.id)) continue;
   const r=(await q(`INSERT INTO public.video_stats(video_id,views,likes,comments,shares,favorites,fetched_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[await mapped('videos',s.publication_id),s.views_count,s.likes_count,s.comments_count,s.shares_count,s.saves_count,s.fetched_at])).rows[0];
   await remember('video_stats',r.id,s.id);
  }
  for(const t of ['channels','videos','channel_daily_stats','video_stats']) await q(`SELECT setval(pg_get_serial_sequence('public.${t}','id'),GREATEST(COALESCE((SELECT max(id) FROM public.${t}),0),1),EXISTS(SELECT 1 FROM public.${t}))`);
  const syncState=(await q(`SELECT cursor->>'older_cursor' AS cursor FROM analytics_v2.account_sync_state WHERE workspace_id=$1 AND account_id=$2 ORDER BY last_success_at DESC NULLS LAST LIMIT 1`,[w,a])).rows[0];
  const cursor=syncState ? syncState.cursor : o.checkpoint.cursor;
  await q(`INSERT INTO public.channel_sync_state(username,older_cursor) VALUES($1,$2) ON CONFLICT(username) DO UPDATE SET older_cursor=$2,active_run_id=NULL,lease_expires_at=NULL`,[account.current_handle,cursor]);
  await assertFixtureParity(q,w,a,source);
  await q(`UPDATE analytics_v2.writer_ownership SET writer='legacy',lease_token=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND account_id=$2`,[w,a]);
 });
}
export async function assertFixtureParity(q:DatabaseQuery,w:string,a:string,source:string) {
 for(const [entity,target,checks] of [
 ['channels','platform_accounts','s.username IS DISTINCT FROM t.current_handle OR s.display_name IS DISTINCT FROM t.display_name OR s.avatar_url IS DISTINCT FROM t.avatar_url OR s.is_verified IS DISTINCT FROM t.is_verified'],
 ['videos','publications','s.video_id IS DISTINCT FROM t.external_publication_id OR s.caption IS DISTINCT FROM t.description OR s.duration::bigint*1000 IS DISTINCT FROM t.duration_ms OR s.cover_url IS DISTINCT FROM t.thumbnail_url OR s.posted_at IS DISTINCT FROM t.published_at'],
 ['channel_daily_stats','account_observations','s.followers::bigint IS DISTINCT FROM t.audience_count OR s.total_likes::bigint IS DISTINCT FROM t.likes_count OR s.video_count::bigint IS DISTINCT FROM t.publications_count OR s.record_date IS DISTINCT FROM t.record_date OR s.fetched_at IS DISTINCT FROM t.fetched_at'],
 ['video_stats','publication_observations','s.views::bigint IS DISTINCT FROM t.views_count OR s.likes::bigint IS DISTINCT FROM t.likes_count OR s.comments::bigint IS DISTINCT FROM t.comments_count OR s.shares::bigint IS DISTINCT FROM t.shares_count OR s.favorites::bigint IS DISTINCT FROM t.saves_count OR s.fetched_at IS DISTINCT FROM t.fetched_at']]) {
  if((await q(`SELECT count(*)::int AS n FROM analytics_v2.legacy_mappings m LEFT JOIN public.${entity} s ON s.id::text=m.legacy_id LEFT JOIN analytics_v2.${target} t ON t.id=m.target_id WHERE m.workspace_id=$1 AND m.source_instance=$2 AND m.entity=$3 AND (s.id IS NULL OR t.id IS NULL OR ${checks})`,[w,source,entity])).rows[0].n) throw new Error('Replay parity mismatch: '+entity);
  if((await q(`SELECT count(*)::int AS n FROM analytics_v2.${target} t WHERE t.workspace_id=$1 AND t.${entity==='channels'?'id':'account_id'}=$2
    ${entity==='channel_daily_stats' ? `AND t.id IN(SELECT DISTINCT ON(record_date) id FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2 AND run_mode='sync' ORDER BY record_date,observed_at DESC,id DESC)` : ''}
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
