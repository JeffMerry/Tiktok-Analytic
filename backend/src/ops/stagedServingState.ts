import {randomUUID} from 'node:crypto';
import type {DatabaseQuery} from '../config/db';
import {assessLegacyReplay} from './legacyReplayCompatibility';
export interface ServingScope {workspaceId:string;accountId:string;sourceInstance:string}
export async function legacyServingFingerprint(query:DatabaseQuery,scope:ServingScope){
 await query("SET LOCAL TIME ZONE 'UTC'");
 const rows=(await query(`SELECT legacy_id FROM analytics_v2.legacy_mappings WHERE workspace_id=$1 AND target_id=$2 AND source_instance=$3 AND entity='channels'`,[scope.workspaceId,scope.accountId,scope.sourceInstance])).rows;
 if(rows.length!==1)throw Error('SERVING_SOURCE_MISMATCH');
 const channel=rows[0].legacy_id;
 const fingerprints:Record<string,string>={};
 for(const [table,where] of [['channels','id=$1::integer'],['videos','channel_id=$1::integer'],['channel_daily_stats','channel_id=$1::integer'],['video_stats','video_id IN(SELECT id FROM public.videos WHERE channel_id=$1::integer)'],['sync_runs','username=(SELECT username FROM public.channels WHERE id=$1::integer)'],['channel_sync_state','username=(SELECT username FROM public.channels WHERE id=$1::integer)']]){
  fingerprints[table]=(await query(`SELECT md5(COALESCE(string_agg(md5(row_to_json(t)::text),'' ORDER BY row_to_json(t)::text COLLATE "C"),'')) AS fingerprint FROM public.${table} t WHERE ${where}`,[channel])).rows[0].fingerprint;
 }
 return fingerprints;
}
export async function publishStagedServing(query:DatabaseQuery,scope:ServingScope,mode:'legacy'|'v2'){
 const state={mode,epoch:randomUUID(),readOnly:mode==='legacy',fingerprints:mode==='legacy'?await legacyServingFingerprint(query,scope):null};
 await query(`UPDATE analytics_v2.writer_ownership SET checkpoint=checkpoint||$3::jsonb WHERE workspace_id=$1 AND account_id=$2`,[scope.workspaceId,scope.accountId,JSON.stringify({stage_only:true,source_instance:scope.sourceInstance,phase:mode,serving:state})]);
 return state;
}
export async function selectStagedServing(query:DatabaseQuery,scope:ServingScope){
 const row=(await query('SELECT writer,provider,checkpoint FROM analytics_v2.writer_ownership WHERE workspace_id=$1 AND account_id=$2',[scope.workspaceId,scope.accountId])).rows[0],state=row?.checkpoint?.serving;
 if(!row||row.checkpoint.stage_only!==true||row.checkpoint.source_instance!==scope.sourceInstance||!state||!['legacy','v2'].includes(state.mode)||row.writer!==state.mode||row.checkpoint.phase!==state.mode||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(state.epoch)||state.mode==='v2'&&row.provider!=='tiktok_rapidapi')throw Error('SERVING_UNAVAILABLE');
 if(state.mode==='legacy'){
  if(state.readOnly!==true||!(await assessLegacyReplay(query,{...scope,providerId:row.provider??undefined,requiredOperation:'verify'})).ready)throw Error('SERVING_UNAVAILABLE');
  const observed=await legacyServingFingerprint(query,scope);
  if(!state.fingerprints||Object.keys(state.fingerprints).length!==Object.keys(observed).length||Object.entries(observed).some(([key,value])=>state.fingerprints[key]!==value))throw Error('SERVING_SNAPSHOT_CHANGED');
 }
 return {mode:state.mode as 'legacy'|'v2',epoch:state.epoch as string,readOnly:state.mode==='legacy',workspaceId:scope.workspaceId,accountId:scope.accountId};
}
