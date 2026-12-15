import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import db from '../src/config/db';
import { buildOverview, getOverview, shiftDate, OverviewVideo } from '../src/services/overview';

const counters = (views: number) => ({ views, likes: views/10, comments: 0, shares: 0 });
const history = [8,9,10,11,12].map((day,i)=>({record_date:`2026-12-${String(day).padStart(2,'0')}`,followers:[100,105,110,120,130][i],total_likes:100+i*10,video_count:day<11?1:2}));
const oldVideo: OverviewVideo = { id:1,video_id:'old',caption:'Old',cover_url:null,duration:10,posted_date:'2026-11-01',posted_at:'2026-11-01T00:00:00Z', latest:counters(200), snapshots:{'2026-12-08':counters(100),'2026-12-10':counters(140),'2026-12-12':counters(200)} };
const newVideo: OverviewVideo = { id:2,video_id:'new',caption:'New',cover_url:null,duration:10,posted_date:'2026-12-11',posted_at:'2026-12-11T01:00:00Z', latest:counters(50), snapshots:{'2026-12-12':counters(50)} };

test('equal completed Thai periods compare period gains, not lifetime percentages',()=>{
 const report=buildOverview(history,[oldVideo,newVideo],2,'2026-12-13');
 assert.equal(report.period.start,'2026-12-11');assert.equal(report.period.end,'2026-12-12');
 assert.equal(report.previous.start,'2026-12-09');assert.equal(report.previous.end,'2026-12-10');
 assert.equal(report.period.followers,20);assert.equal(report.previous.followers,10);assert.equal(report.comparison.followers.percent,100);
 assert.equal(report.period.views,110);assert.equal(report.previous.views,40);assert.equal(report.comparison.views.percent,175);
 assert.equal(report.period.published,1);assert.equal(report.cohort.medianViews,50);
 assert.deepEqual(report.daily.map(p=>p.followers),[10,10]);
 assert.deepEqual(report.daily.map(p=>p.followersTotal),[120,130]);
});

test('missing channel boundaries never silently shorten periods or fabricate zero growth',()=>{
 const report=buildOverview(history.filter(h=>h.record_date!=='2026-12-10'),[oldVideo,newVideo],2,'2026-12-13');
 assert.equal(report.period.followers,null);assert.equal(report.period.views,null);assert.equal(report.comparison.followers.percent,null);
 assert.equal(report.daily[0].followers,null);assert.equal(report.daily[1].followers,10);
 assert.deepEqual(report.daily.map(p=>p.followersTotal),[120,130]);
});

test('cumulative followers preserve missing dates rather than reconstructing from changes',()=>{
 const report=buildOverview(history.filter(h=>h.record_date!=='2026-12-11'),[oldVideo,newVideo],2,'2026-12-13');
 assert.deepEqual(report.daily.map(p=>p.followersTotal),[null,130]);
 assert.deepEqual(report.daily.map(p=>p.followers),[null,null]);
});

test('late discovery of an old clip cannot inflate views, while new posts have a zero starting counter',()=>{
 const late={...oldVideo,snapshots:{'2026-12-12':counters(200)}};
 const report=buildOverview(history,[late,newVideo],2,'2026-12-13');
 assert.equal(report.period.views,null);assert.equal(report.period.videoSnapshotsComplete,false);
 assert.equal(report.topGainers.length,1);assert.equal(report.topGainers[0].video_id,'new');assert.equal(report.topGainers[0].viewIncrease,50);
 const stale={...oldVideo,snapshots:{'2026-12-08':counters(100),'2026-12-10':counters(140),'2026-12-11':counters(200)}};
 assert.equal(buildOverview(history,[stale,newVideo],2,'2026-12-13').period.views,null);
});

test('counter corrections, missing counters, zero/negative comparison bases remain explicit',()=>{
 const corrected={...oldVideo,snapshots:{...oldVideo.snapshots,'2026-12-12':counters(90)}};
 assert.equal(buildOverview(history,[corrected,newVideo],2,'2026-12-13').period.views,null);
 const missing={...newVideo,snapshots:{'2026-12-12':{...counters(50),likes:null}}};
 assert.equal(buildOverview(history,[oldVideo,missing],2,'2026-12-13').period.engagement,null);
 const unchanged=history.map(h=>({...h,followers:100}));
 assert.equal(buildOverview(unchanged,[oldVideo,newVideo],2,'2026-12-13').comparison.followers.percent,null);
 assert.equal(buildOverview([],[],2,'2026-12-13').period.views,null);
});

test('cohort uses latest weighted ER and median, excluding clips outside publication dates and unmeasured clips',()=>{
 const more={...newVideo,id:3,video_id:'third',latest:{views:950,likes:190,comments:0,shares:0}};
 const unknown={...newVideo,id:4,video_id:'unknown',latest:null};
 const report=buildOverview(history,[oldVideo,newVideo,more,unknown],2,'2026-12-13');
 assert.equal(report.cohort.tracked,3);assert.equal(report.cohort.measured,2);
 assert.equal(report.cohort.medianViews,500);assert.equal(report.cohort.engagement,19.5);
 assert.equal(report.topVideos[0].video_id,'third');
 assert.equal(shiftDate('2027-01-01',-1),'2026-12-31');assert.equal(shiftDate('2024-03-01',-1),'2024-02-29');
});

test('overview SQL uses exact Bangkok snapshot dates, latest intraday samples and read-only queries',async()=>{
 const pg=new PGlite();
 try {
  await pg.exec(readFileSync(resolve(__dirname,'../schema.sql'),'utf8'));
  await pg.exec(`INSERT INTO channels(id,username) VALUES(1,'demo');
   INSERT INTO channel_daily_stats(channel_id,followers,total_likes,video_count,record_date,fetched_at)
     VALUES(1,100,100,1,'2026-12-08','2026-12-08T12:00:00+07:00'),(1,105,110,1,'2026-12-09','2026-12-09T12:00:00+07:00'),
     (1,110,120,1,'2026-12-10','2026-12-10T12:00:00+07:00'),(1,120,130,2,'2026-12-11','2026-12-11T12:00:00+07:00'),(1,130,140,2,'2026-12-12','2026-12-12T12:00:00+07:00');
   INSERT INTO videos(id,channel_id,video_id,posted_at) VALUES(1,1,'old','2026-11-01T00:00:00+07:00'),(2,1,'new','2026-12-11T01:00:00+07:00');
   INSERT INTO video_stats(video_id,views,likes,comments,shares,fetched_at) VALUES
     (1,100,10,0,0,'2026-12-08T12:00:00+07:00'),(1,140,14,0,0,'2026-12-10T12:00:00+07:00'),
     (1,190,19,0,0,'2026-12-12T10:00:00+07:00'),(1,200,20,0,0,'2026-12-12T12:00:00+07:00'),
     (2,50,5,0,0,'2026-12-12T12:00:00+07:00'),(2,999,99,0,0,'2026-12-13T00:01:00+07:00');`);
  const query=(async(sql:string,params?:unknown[])=>{assert.match(sql.trim(),/^SELECT/);return pg.query(sql,params);}) as typeof db.query;
  const report=await getOverview('demo',2,query,new Date('2026-12-12T18:00:00Z'));
  assert.ok(report);assert.equal(report.period.views,110);assert.equal(report.previous.views,40);
  assert.equal(report.cohort.totalViews,999);assert.equal(report.quality.trackedVideos,2);assert.equal(report.profile.followers,130);
  assert.equal(await getOverview('missing',2,query),null);
 }finally{await pg.close();}
});
