import {test} from 'node:test';import assert from 'node:assert/strict';
import {checkLegacyReplayCompatibility,type LegacyReplayDataset} from '../src/ops/legacyReplayCompatibility';
const now=new Date('2026-12-18T00:00:00Z');
function dataset():LegacyReplayDataset{return {account:{current_handle:'unit',display_name:null,eligible:true},publications:[{external_publication_id:'clip',duration_ms:'1000',eligible:true}],profiles:[{audience_count:'1',likes_count:'2',publications_count:'1',record_date:'2026-12-17',eligible:true}],observations:[{views_count:'3',likes_count:null,comments_count:0,shares_count:0,saves_count:0,eligible:true}],runs:[{mode:'sync',status:'success',pages_processed:1,videos_processed:1,profile_saved:true,sweep_completed:true,request_count:2}],state:{cursor:{older_cursor:null}}};}
test('legacy compatibility preserves explicit NULL cursor and nullable video metrics',()=>{assert.deepEqual(checkLegacyReplayCompatibility(dataset(),now),{ready:true,blockedBy:[]});});
for(const [name,mutate,code] of [
 ['overflow',(d:LegacyReplayDataset)=>d.observations[0].views_count='2147483648','LEGACY_INT_RANGE'],
 ['unsafe numeric',(d:LegacyReplayDataset)=>d.profiles[0].likes_count=9007199254740992,'LEGACY_INT_RANGE'],
 ['required NULL',(d:LegacyReplayDataset)=>d.profiles[0].audience_count=null,'LEGACY_REQUIRED_VALUE_UNKNOWN'],
 ['fractional seconds',(d:LegacyReplayDataset)=>d.publications[0].duration_ms='1001','LEGACY_DURATION_LOSS'],
 ['long identity',(d:LegacyReplayDataset)=>d.publications[0].external_publication_id='a'.repeat(101),'LEGACY_TEXT_LENGTH'],
 ['ambiguous identity',(d:LegacyReplayDataset)=>d.identityConflict=true,'LEGACY_IDENTITY_AMBIGUOUS'],
 ['expired observation',(d:LegacyReplayDataset)=>d.observations[0].expires_at=now.toISOString(),'LEGACY_DATA_EXPIRED_OR_UNAUTHORIZED'],
 ['expired policy',(d:LegacyReplayDataset)=>d.account!.eligible=false,'LEGACY_DATA_EXPIRED_OR_UNAUTHORIZED'],
 ['unknown progress',(d:LegacyReplayDataset)=>d.runs[0].pages_processed=null,'LEGACY_REPLAY_PROGRESS_UNKNOWN'],
 ['missing cursor',(d:LegacyReplayDataset)=>d.state!.cursor={},'LEGACY_CURSOR_UNKNOWN'],
 ['active run',(d:LegacyReplayDataset)=>d.runs[0].status='running','LEGACY_ACTIVE_RUN'],
] as const)test(`legacy compatibility refuses ${name}`,()=>{const d=dataset();mutate(d);assert.ok(checkLegacyReplayCompatibility(d,now).blockedBy.includes(code));});
