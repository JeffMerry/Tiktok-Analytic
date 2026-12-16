import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleStagingRequest } from '../../frontend/lib/staging-proxy';

const env = { NEXT_PUBLIC_DATA_MODE: 'staging-v2', STAGING_FRONTEND_ENABLED: 'true', STAGING_API_TOKEN: 'private-token-'.repeat(4) };
const path = ['analytics', 'overview', 'demo'];
const request = (url = 'http://localhost:3000/api/staging/analytics/overview/demo?days=7', init?: RequestInit) => new Request(url, init);
const healthy = () => Response.json({ status: 'OK', dataMode: 'staging-v2', schedulerMode: 'off' });
function transport(responses: (() => Response)[] = [healthy, () => Response.json({ apiVersion: 2, status: 'Success', data: { count: 1 } })]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (url: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    assert.ok(next, 'unexpected outbound call');
    return next();
  }) as typeof fetch;
  return { calls, fetcher };
}
test('staging proxy validates health, maps v2 path and forwards only private bearer', async () => {
  const { calls, fetcher } = transport();
  const response = await handleStagingRequest(request(undefined, { headers: { Cookie: 'secret=browser', Authorization: 'Bearer client', 'X-Workspace-Id': 'spoof', Origin: 'http://localhost:3000' } }), path, { env, fetch: fetcher });
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, 'http://127.0.0.1:5001/health');
  assert.equal(calls[1].url, 'http://127.0.0.1:5001/api/v2/analytics/overview/demo?days=7');
  for (const call of calls) {
    assert.deepEqual(call.init?.headers, { Authorization: `Bearer ${env.STAGING_API_TOKEN}`, Accept: 'application/json' });
    assert.equal(call.init?.redirect, 'error');
    assert.equal(call.init?.cache, 'no-store');
    assert.equal(call.init?.credentials, 'omit');
  }
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.ok(!(await response.text()).includes(env.STAGING_API_TOKEN));
});
test('missing gates, unsafe targets and missing tokens fail before outbound access', async () => {
  for (const overrides of [ {NEXT_PUBLIC_DATA_MODE:'legacy'}, {NEXT_PUBLIC_DATA_MODE:'unknown'}, {STAGING_FRONTEND_ENABLED:'false'}, {STAGING_API_TOKEN:''}, {STAGING_API_TOKEN:'short'}, ...['https://127.0.0.1:5001/api','http://localhost:5001/api','http://127.1:5001/api','http://2130706433:5001/api','http://example.com:5001/api','http://127.0.0.1:5000/api','http://127.0.0.1:6000/api','http://u:p@127.0.0.1:5001/api','http://127.0.0.1:5001/api?x=y','http://127.0.0.1:5001/api#x'].map(STAGING_API_BASE_URL=>({STAGING_API_BASE_URL})) ]) {
    const {calls,fetcher}=transport([]);
    assert.equal((await handleStagingRequest(request(),path,{env:{...env,...overrides},fetch:fetcher})).status,503);
    assert.equal(calls.length,0);
  }
});
test('nonlocal requests, cross origin, mutations and query spoofing never reach backend', async () => {
  const cases: [Request,string[]][] = [
    [request('http://example.com/api/staging/analytics/overview/demo'),path],
    [request(undefined,{headers:{Origin:'http://evil.test'}}),path],
    [request(undefined,{headers:{'Sec-Fetch-Site':'cross-site'}}),path],
    [request(undefined,{method:'POST'}),path],
    [request(),['track','demo']], [request(),['backfill','demo']], [request(),['cron','daily-sync']],
    [request(),['analytics','overview','..']],
    [request('http://localhost:3000/api/staging/analytics/overview/demo?workspaceId=spoof'),path],
    [request('http://localhost:3000/api/staging/analytics/overview/demo?days=1&days=2'),path],
  ];
  for(const [req,route] of cases){const {calls,fetcher}=transport([]);assert.notEqual((await handleStagingRequest(req,route,{env,fetch:fetcher})).status,200);assert.equal(calls.length,0);}
});
test('legacy or scheduler-enabled health prevents report fetch; errors are sanitized', async()=>{
  for(const health of [()=>Response.json({status:'OK',dataMode:'legacy',schedulerMode:'off'}),()=>Response.json({status:'OK',dataMode:'staging-v2',schedulerMode:'internal'}),()=>new Response('secret database error',{status:500}),()=>new Response(null,{status:302,headers:{Location:'https://example.com'}})]){
    const {calls,fetcher}=transport([health]); const response=await handleStagingRequest(request(),path,{env,fetch:fetcher});
    assert.equal(response.status,503);assert.equal(calls.length,1);assert.deepEqual(await response.json(),{status:'Error',code:'STAGING_UNAVAILABLE'});
  }
  const response=await handleStagingRequest(request(),path,{env,fetch:(async()=>{throw new Error(env.STAGING_API_TOKEN)}) as typeof fetch});
  assert.ok(!(await response.text()).includes(env.STAGING_API_TOKEN));
});
test('sync status is read-only and images pass only raster responses without upstream headers',async()=>{
  const sync=transport();assert.equal((await handleStagingRequest(request('http://localhost:3000/api/staging/sync/demo'),['sync','demo'],{env,fetch:sync.fetcher})).status,200);
  assert.equal(sync.calls[1].url,'http://127.0.0.1:5001/api/sync/demo');
  for(const contentType of ['image/svg+xml','text/html','image/jpeg']){
    const {fetcher}=transport([healthy,()=>new Response(new Uint8Array([255,216,255,0]),{headers:{'Content-Type':contentType,'Set-Cookie':'secret=1','Authorization':'secret'}})]);
    const response=await handleStagingRequest(request('http://localhost:3000/api/staging/analytics/proxy-image?url=https%3A%2F%2Fcdn.tiktokcdn.com%2Fimage.jpg'),['analytics','proxy-image'],{env,fetch:fetcher});
    assert.equal(response.status,contentType==='image/jpeg'?200:503);assert.equal(response.headers.get('set-cookie'),null);assert.equal(response.headers.get('authorization'),null);
  }
});
