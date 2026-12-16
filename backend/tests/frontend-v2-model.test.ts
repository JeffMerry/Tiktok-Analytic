import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.NEXT_PUBLIC_DATA_MODE='staging-v2';
const {formatMetric,formatCompactMetric,metricRatio,sumMetrics,safeChartNumber,percentMetric,imageSource}=require('../../frontend/lib/metrics');
const {adaptV2Video,videoPageData,assertV2}=require('../../frontend/src/services/api');
test('frontend counters retain exact strings and unknown measurements',()=>{
 assert.equal(formatMetric('9007199254740993'),'9,007,199,254,740,993');
 assert.equal(formatCompactMetric('9007199254740993'),'9,007,199,254,740,993');
 assert.equal(formatMetric(null),'—');assert.equal(formatMetric(0),'0');
 assert.equal(percentMetric(null),'—');assert.equal(percentMetric('—'),'—');
 assert.equal(safeChartNumber('9007199254740993'),null);assert.equal(safeChartNumber(0),0);
 assert.equal(sumMetrics(['9007199254740993',1]),'9007199254740994');
 assert.equal(sumMetrics([1,null]),null);assert.equal(sumMetrics([]),0);
 assert.equal(metricRatio(1,3), '33.33');assert.equal(metricRatio(null,3),'—');assert.equal(metricRatio(3,0),'—');
 assert.equal(metricRatio('9007199254740993','9007199254740993'),'100.00');
});
test('v2 model keeps UUIDs, NULL and precise pagination without legacy fallback',()=>{
 const input={id:'11111111-1111-4111-8111-111111111111',video_id:'external',caption:null,cover_url:null,duration:null,posted_at:null,posted_date:null,latest:{views:'9007199254740993',likes:0,comments:0,shares:0}};
 const row=adaptV2Video(input);assert.equal(row.id,input.id);assert.equal(row.views_count,'9007199254740993');assert.equal(row.likes_count,0);
 const missing=adaptV2Video({...input,latest:null});assert.equal(missing.views_count,null);assert.equal(missing.engagement_rate,null);
 const page=videoPageData({apiVersion:2,data:{data:[input],pagination:{total:'9007199254740993',page:1,totalPages:'9007199254740993'}}});
 assert.equal(page.pagination.total,'9007199254740993');assert.equal(page.data[0].id,input.id);
 assert.throws(()=>assertV2({apiVersion:1}));assert.throws(()=>videoPageData({apiVersion:2,data:[input]}));
 assert.equal(imageSource('https://p16.tiktokcdn.com/a'),'/api/staging/analytics/proxy-image?url=https%3A%2F%2Fp16.tiktokcdn.com%2Fa');
});
