import type { DatabaseQuery } from '../config/db';
import { reportingDate } from '../services/reporting';
import { shiftDate } from '../services/overviewModel';
import { integer, exact, ratio, difference, change, type Exact } from './exactMetrics';
import {eligibleSQL} from './retentionWorker';
export interface ReaderBinding { workspaceId: string; accountId: string; requiredOperation: 'verify' | 'analytics' }
export interface VideoOptions { page?: number; limit?: number; sortBy?: string; order?: string; search?: string }
type Row = Record<string, any>;
const keys = ['views','likes','comments','shares'] as const;
const sum = (rows: Row[], key: string): bigint | null => !rows.length || rows.some(r => r[key] == null) ? null : rows.reduce((n,r) => n + integer(r[key])!,0n);
const engagement = (r: Row) => keys.some(k => r[k] == null) || integer(r.views)! <= 0n ? null : ratio((integer(r.likes)! + integer(r.comments)! + integer(r.shares)!)*100n,integer(r.views));
const iso = (v: any) => v == null ? null : new Date(v).toISOString();
const metric = (r: Row) => ({ views: exact(integer(r.views_count)), likes: exact(integer(r.likes_count)), comments: exact(integer(r.comments_count)), shares: exact(integer(r.shares_count)), favorites: exact(integer(r.saves_count)), metric_status: r.metric_status, fetched_at: iso(r.fetched_at), observed_at: iso(r.observed_at) });
/** Server-bound reader. Expired observations are removed BEFORE latest selection: an older,
 * still eligible observation may be shown with its original timestamps, never refreshed. */
export function createProductionReader(query: DatabaseQuery, binding: ReaderBinding) {
  if (!binding.workspaceId || !binding.accountId || !['verify','analytics'].includes(binding.requiredOperation)) throw new Error('INVALID_READER_BINDING');
  const bound = { ...binding };
  const policy = (alias: string) => `JOIN analytics_v2.source_policy_versions policy ON policy.id=${alias}.policy_version AND policy.provider=${alias}.source_provider AND policy.access_basis=${alias}.access_basis AND policy.allowed_operations ? $4 AND policy.effective_at <= $3 AND ($4<>'analytics' OR policy.expires_at IS NOT NULL) AND (policy.expires_at IS NULL OR policy.expires_at>$3)`;
  const scope = (alias: string, expiry: string) => `${alias}.workspace_id=$1 AND ${alias}.${alias==='a'?'id':'account_id'}=$2 AND ${alias}.source_provider='tiktok_rapidapi' AND ${eligibleSQL(alias,'policy',expiry,alias==='o'?'fetched_at':'metadata_fetched_at','$3')}`;
  async function load(username: string, now = new Date(), days = 365) {
    const args = [bound.workspaceId,bound.accountId,now,bound.requiredOperation];
    const account = await query(`SELECT a.* FROM analytics_v2.platform_accounts a ${policy('a')} WHERE ${scope('a','metadata_expires_at')} AND a.platform='tiktok' AND a.current_handle=$5`, [...args,username]);
    if (!account.rows.length) return null;
    const publications = await query(`SELECT p.id,p.external_publication_id AS video_id,p.description AS caption,p.thumbnail_url AS cover_url,p.duration_ms::text,p.published_at AS posted_at FROM analytics_v2.publications p ${policy('p')} WHERE ${scope('p','metadata_expires_at')} AND p.platform='tiktok' ORDER BY p.published_at DESC NULLS LAST,p.id`,args);
    const accounts = await query(`SELECT o.id,o.audience_count::text,o.likes_count::text,o.publications_count::text,o.record_date::text,o.metric_status,o.fetched_at,o.observed_at FROM analytics_v2.account_observations o ${policy('o')} WHERE ${scope('o','expires_at')} AND o.audience_kind='followers' ORDER BY o.observed_at DESC,o.fetched_at DESC,o.id DESC`,args);
    const observations = await query(`SELECT * FROM (SELECT row_number() OVER (PARTITION BY o.publication_id ORDER BY o.observed_at DESC,o.fetched_at DESC,o.id DESC) AS rank,o.id,o.publication_id,o.views_count::text,o.likes_count::text,o.comments_count::text,o.shares_count::text,o.saves_count::text,o.metric_status,o.fetched_at,o.observed_at FROM analytics_v2.publication_observations o ${policy('o')} JOIN analytics_v2.publications p ON p.workspace_id=o.workspace_id AND p.account_id=o.account_id AND p.id=o.publication_id AND p.platform='tiktok' AND p.source_provider='tiktok_rapidapi' JOIN analytics_v2.source_policy_versions publication_policy ON publication_policy.id=p.policy_version AND publication_policy.provider=p.source_provider AND publication_policy.access_basis=p.access_basis AND publication_policy.allowed_operations ? $4 AND publication_policy.effective_at<=$3 AND ${eligibleSQL('p','publication_policy','metadata_expires_at','metadata_fetched_at','$3')} WHERE ${scope('o','expires_at')} AND (p.metadata_expires_at IS NULL OR p.metadata_expires_at>$3) ORDER BY o.observed_at DESC,o.fetched_at DESC,o.id DESC) eligible WHERE rank=1 OR (observed_at AT TIME ZONE 'Asia/Bangkok')::date=ANY($5::date[]) ORDER BY observed_at DESC,fetched_at DESC,id DESC`,[...args,[shiftDate(reportingDate(now),-days*2-1),shiftDate(reportingDate(now),-days-1),shiftDate(reportingDate(now),-1)]]);
    const history: Row[] = [], seen = new Set<string>();
    for (const o of accounts.rows) { const date = o.record_date ?? reportingDate(new Date(o.observed_at)); if (!seen.has(date)) { seen.add(date); history.push({record_date:date, followers:exact(integer(o.audience_count)),total_likes:exact(integer(o.likes_count)),video_count:exact(integer(o.publications_count)),metric_status:o.metric_status,fetched_at:iso(o.fetched_at)}); } }
    history.sort((a,b) => a.record_date.localeCompare(b.record_date));
    const videos: Row[] = publications.rows.map(p => {
      const obs = observations.rows.filter(o => o.publication_id===p.id && (!p.posted_at || new Date(o.observed_at)>=new Date(p.posted_at)));
      const snapshots: Row = {}; for (const o of obs) { const day=reportingDate(new Date(o.observed_at)); if (!snapshots[day]) snapshots[day]=metric(o); }
      return {...p,posted_at:iso(p.posted_at),posted_date:p.posted_at?reportingDate(new Date(p.posted_at)):null,duration:p.duration_ms==null?null:ratio(integer(p.duration_ms),1000n,3),latest:obs.length?metric(obs[0]):null,snapshots};
    });
    const a=account.rows[0], last=history.at(-1);
    return {videos,history,profile:{id:a.id,username:a.current_handle,displayName:a.display_name,avatarUrl:a.avatar_url,isVerified:a.is_verified,followers:last?.followers??null,likes:last?.total_likes??null,videoCount:last?.video_count??null,metric_status:last?.metric_status??null,recordedDate:last?.record_date??null,updatedAt:last?.fetched_at??null}};
  }
  async function overview(username: string, days: number, now = new Date()) {
    if (!Number.isInteger(days)||days<1||days>365) throw new Error('Invalid days');
    const data=await load(username,now,days); if (!data) return null;
    const {videos,history,profile}=data, today=reportingDate(now), dayMap=new Map(history.map(h=>[h.record_date,h]));
    function period(start:string,end:string): Row {
      const baseline=shiftDate(start,-1), first=dayMap.get(baseline),last=dayMap.get(end);
      const eligible=videos.filter(v=>v.posted_date===null||v.posted_date<=end),old=eligible.filter(v=>v.posted_date&&v.posted_date<start);
      const complete=!!first&&!!last&&BigInt(eligible.length)===integer(last.video_count)&&BigInt(old.length)===integer(first.video_count)&&eligible.every(v=>v.posted_date&&v.snapshots[end]&&(v.posted_date>=start||v.snapshots[baseline]));
      const delta=(key:string) => { if(!complete)return null; let total=0n; for(const v of eligible){const a=integer(v.snapshots[end][key]),b=v.posted_date>=start?0n:integer(v.snapshots[baseline][key]); if(a===null||b===null||a<b)return null;total+=a-b;}return exact(total); };
      const counters=Object.fromEntries(keys.map(k=>[k,delta(k)]));
      return {start,end,baseline,observedDays:history.filter(h=>h.record_date>=start&&h.record_date<=end).length,boundaryDaysAvailable:!!first&&!!last,videoSnapshotsComplete:complete,followers:difference(last?.followers,first?.followers),channelLikes:difference(last?.total_likes,first?.total_likes),...counters,engagement:engagement(counters),published:videos.filter(v=>v.posted_date&&v.posted_date>=start&&v.posted_date<=end).length};
    }
    const current=period(shiftDate(today,-days),shiftDate(today,-1)), previous=period(shiftDate(today,-days*2),shiftDate(today,-days-1));
    const cohort=videos.filter(v=>v.posted_date&&v.posted_date>=current.start&&v.posted_date<=current.end),measured=cohort.filter(v=>v.latest&&keys.every(k=>v.latest[k]!=null)), totals=Object.fromEntries(keys.map(k=>[k,exact(sum(measured.map(v=>v.latest),k))]));
    const ranked=[...measured].sort((a,b)=>compare(b.latest.views,a.latest.views)||a.id.localeCompare(b.id)),sorted=[...ranked].reverse();
    const daily=Array.from({length:days},(_,i)=>{const date=shiftDate(current.start,i),a=dayMap.get(date),b=dayMap.get(shiftDate(date,-1));return {date,followersTotal:a?.followers??null,followers:difference(a?.followers,b?.followers),likes:difference(a?.total_likes,b?.total_likes),published:videos.filter(v=>v.posted_date===date).length};});
    const gainers=videos.flatMap(v=>{if(!v.posted_date||v.posted_date>current.end)return [];const a=integer(v.snapshots[current.end]?.views),b=v.posted_date>=current.start?0n:integer(v.snapshots[current.baseline]?.views);return a===null||b===null||a<b?[]:[{...v,viewIncrease:exact(a-b)}];}).sort((a:Row,b:Row)=>compare(b.viewIncrease,a.viewIncrease)||a.id.localeCompare(b.id)).slice(0,5);
    return {generatedAt:now.toISOString(),profile,quality:{trackedVideos:videos.length,reportedVideos:profile.videoCount,measuredVideos:videos.filter(v=>v.latest?.views!=null).length,oldestVideoUpdate:videos.map(v=>v.latest?.fetched_at).filter(Boolean).sort()[0]??null},days,timeZone:'Asia/Bangkok',excludesToday:true,period:current,previous,comparison:{followers:change(current.followers,previous.followers),views:change(current.views,previous.views),published:change(current.videoSnapshotsComplete?current.published:null,previous.videoSnapshotsComplete?previous.published:null),engagement:change(current.engagement,previous.engagement)},daily,cohort:{tracked:cohort.length,measured:measured.length,totalViews:totals.views,totalLikes:totals.likes,totalComments:totals.comments,totalShares:totals.shares,medianViews:sorted.length?ratio(integer(sorted[Math.floor((sorted.length-1)/2)].latest.views)!+integer(sorted[Math.floor(sorted.length/2)].latest.views)!,2n,1):null,avgViews:measured.length?ratio(integer(totals.views),BigInt(measured.length),0):null,engagement:engagement(totals)},topVideos:ranked.slice(0,5),topGainers:gainers};
  }
  async function videos(username:string, options:VideoOptions={},now=new Date()) {
    const page=options.page??1,limit=options.limit??20;
    if(!Number.isSafeInteger(page)||page<1||page>1000000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('Invalid pagination');
    const allowed:Record<string,string>={views_count:'views',likes_count:'likes',comments_count:'comments',shares_count:'shares',posted_at:'posted_at'};
    const key=allowed[options.sortBy??'posted_at'];if(!key||options.order&&!['ASC','DESC','asc','desc'].includes(options.order))throw new Error('Invalid sort');
    if(options.search&&options.search.length>500)throw new Error('Invalid search');
        const args=[bound.workspaceId,bound.accountId,now,bound.requiredOperation];
    const account=await query(`SELECT a.id FROM analytics_v2.platform_accounts a ${policy('a')} WHERE ${scope('a','metadata_expires_at')} AND a.platform='tiktok' AND a.current_handle=$5`,[...args,username]);
    if(!account.rows.length)return null;
    const from=`FROM analytics_v2.publications p ${policy('p')}`;
    const where=`WHERE ${scope('p','metadata_expires_at')} AND p.platform='tiktok' AND ($5::text IS NULL OR strpos(lower(p.description),lower($5))>0)`;
    const search=options.search??null;
    const count=(await query(`SELECT count(*)::text AS total ${from} ${where}`,[...args,search])).rows[0];
    const sqlKey=key==='posted_at'?'p.published_at':`latest.${key}_count`;
    const result=await query(`SELECT p.id,p.external_publication_id AS video_id,p.description AS caption,p.thumbnail_url AS cover_url,p.duration_ms::text,p.published_at AS posted_at,latest.id AS observation_id,latest.views_count::text,latest.likes_count::text,latest.comments_count::text,latest.shares_count::text,latest.saves_count::text,latest.metric_status,latest.observed_at,latest.fetched_at ${from}
      LEFT JOIN LATERAL (SELECT o.* FROM analytics_v2.publication_observations o ${policy('o')} WHERE ${scope('o','expires_at')} AND o.publication_id=p.id AND (p.published_at IS NULL OR o.observed_at>=p.published_at) ORDER BY o.observed_at DESC,o.fetched_at DESC,o.id DESC LIMIT 1) latest ON true
      ${where} ORDER BY ${sqlKey} ${options.order?.toUpperCase()==='ASC'?'ASC':'DESC'} NULLS LAST,p.id LIMIT $6 OFFSET $7`,[...args,search,limit,(page-1)*limit]);
    return {pagination:{total:exact(integer(count.total)),page,limit,totalPages:exact((integer(count.total)!+BigInt(limit-1))/BigInt(limit))},data:result.rows.map(r=>{const latest=r.observation_id?metric(r):null;return {...r,posted_at:iso(r.posted_at),duration:r.duration_ms==null?null:ratio(integer(r.duration_ms),1000n,3),tiktok_video_id:r.video_id,latest,views_count:latest?.views??null,likes_count:latest?.likes??null,comments_count:latest?.comments??null,shares_count:latest?.shares??null,favorites_count:latest?.favorites??null,engagement_rate:latest?engagement(latest):null};})};
  }return {overview,videos,
    channel: overview,
    growth:async(username:string,days:number,now=new Date())=>{const o=await overview(username,days,now);return o?{days,timeZone:o.timeZone,chartData:o.daily,summary:o.comparison}:null;},
    trends:async(username:string,now=new Date())=>(await load(username,now))?.history??null,
    calendar:async(username:string,year:number,month:number,now=new Date())=>{if(!Number.isInteger(year)||year<2000||year>2100||!Number.isInteger(month)||month<1||month>12)throw new Error('Invalid year or month');const d=await load(username,now);if(!d)return null;const rows=d.videos.filter(v=>v.posted_date?.startsWith(`${year}-${String(month).padStart(2,'0')}`));return {year,month,videos:rows,summary:{totalVideos:rows.length,totalViews:exact(sum(rows.map(v=>v.latest??{}),'views')),totalLikes:exact(sum(rows.map(v=>v.latest??{}),'likes'))}};},
    bestTime:async(username:string,now=new Date())=>{const d=await load(username,now);if(!d)return null;const groups=new Map<string,Row[]>();for(const v of d.videos){if(!v.posted_at)continue;const date=new Date(new Date(v.posted_at).getTime()+7*3600000),key=`${date.getUTCDay()}:${date.getUTCHours()}`;groups.set(key,[...(groups.get(key)??[]),v.latest??{}]);}return {timeZone:'Asia/Bangkok',slots:[...groups].map(([slot,rows])=>({slot,videoCount:rows.length,avgViews:ratio(sum(rows,'views'),BigInt(rows.length),0)}))};},
    image:async(url:string,now=new Date())=>{const a=await query<{current_handle:string}>(`SELECT a.current_handle FROM analytics_v2.platform_accounts a ${policy('a')} WHERE ${scope('a','metadata_expires_at')} AND a.platform='tiktok'`,[bound.workspaceId,bound.accountId,now,bound.requiredOperation]);if(!a.rows.length)return null;const d=await load(a.rows[0].current_handle,now);if(!d)return null;if(d.profile.avatarUrl===url)return {video_id:null,username:d.profile.username,kind:'avatar' as const};const video=d.videos.find(v=>v.cover_url===url);return video?{video_id:video.video_id,username:d.profile.username,kind:'video' as const}:null;}
  };
}
function compare(a:Exact,b:Exact){if(a===null)return b===null?0:-1;if(b===null)return 1;const x=integer(a)!,y=integer(b)!;return x<y?-1:x>y?1:0;}




