import test from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApplication } from '../src/app';
import { readSecurityConfig } from '../src/services/security';
import { reportingDate } from '../src/services/reporting';
import { createDatabase } from './helpers/legacyFixture';

const KEY = 'reader-'.padEnd(40, 'x'), ADMIN = 'admin-'.padEnd(40, 'x');

async function serve(work: (call: (method: string, params?: object, key?: string) => Promise<Response>, get: (path: string) => Promise<any>, base: string, sql: string[]) => Promise<void>, mcpKey = KEY) {
    const { pg, query } = await createDatabase(), sql: string[] = [];
    await pg.exec(`INSERT INTO social.creators(id,slug,name) VALUES (90,'one','ช่องหนึ่ง'),(91,'two','ช่องสอง');
        INSERT INTO social.accounts(id,platform,handle,is_active,creator_id) VALUES (60,'tiktok','tt',true,90),(61,'youtube','yt',true,91);
        INSERT INTO social.posts(id,account_id,platform_post_id,caption,duration_sec,published_at,thumbnail_url,last_seen_at) VALUES
            (701,60,'a','ทำขนมปัง ' || repeat('ก',300),60,now() - interval '3 days','https://tt/a',now()),(702,61,'b','ของช่องสอง',60,now() - interval '3 days',NULL,now());
        INSERT INTO social.post_snapshots(post_id,date,fetched_at,views,likes) VALUES (701,'${reportingDate(new Date())}',now(),400,10),(702,'${reportingDate(new Date())}',now(),500,NULL);`);
    const recorded = (async (text: string, params?: unknown[]) => { sql.push(text); return query(text, params as any); }) as typeof query;
    const sync = { config: { schedulerMode: 'off' }, status: async () => ({}), start: async () => { throw new Error('must not sync'); } } as any;
    const app = createApplication({ query: recorded, transaction: async (run: any) => run(recorded) } as any, sync, readSecurityConfig({ SYNC_API_TOKEN: ADMIN, MCP_READ_TOKEN: mcpKey }));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const call = (method: string, params: object = {}, key = KEY) => fetch(`${base}/mcp`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    try { await work(call, async path => (await (await fetch(`${base}/social${path}`)).json()).data, base, sql); }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await pg.close(); }
}
/** The JSON-RPC result, whether it came as JSON or as an event stream. */
const result = async (response: Response) => {
    const text = await response.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find(line => line.startsWith('data: {'))!.slice(6)).result;
};

test('only the assistant key opens the endpoint, and it opens nothing else', async () => {
    await serve(async (call, _get, base) => {
        for (const key of ['', 'wrong'.padEnd(40, 'x'), ADMIN]) assert.equal((await call('tools/list', {}, key)).status, 401);
        assert.equal((await call('tools/list')).status, 200);
        const headers = { authorization: `Bearer ${KEY}` };
        assert.equal((await fetch(`${base}/track/tiktok/tt`, { method: 'POST', headers })).status, 401, 'the key cannot start a collection');
        assert.equal((await fetch(`${base}/mcp`, { headers })).status, 405);
    });
    await serve(async call => assert.equal((await call('tools/list')).status, 503), '');
});

test('the tools are the six reports, all marked read-only', async () => {
    await serve(async call => {
        const started = await result(await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }));
        assert.equal(started.serverInfo.name, 'beenoi');
        assert.match(started.instructions, /read-only/);
        const { tools } = await result(await call('tools/list'));
        assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), ['get_calendar', 'get_clip', 'get_insights', 'get_overview', 'list_channels', 'search_clips']);
        assert.ok(tools.every((tool: any) => tool.annotations.readOnlyHint === true && tool.inputSchema.type === 'object'));
    });
});

test('answers match the reports of the asked channel and write no statistics', async () => {
    await serve(async (call, get, _base, sql) => {
        const use = async (name: string, args: object) => {
            const { isError = false, content } = await result(await call('tools/call', { name, arguments: args }));
            return { isError, text: content[0].text as string };
        };
        const read = async (name: string, args: object) => { const { isError, text } = await use(name, args); assert.equal(isError, false, text); return JSON.parse(text); };

        assert.deepEqual(await read('list_channels', {}), [{ id: 'one', name: 'ช่องหนึ่ง' }, { id: 'two', name: 'ช่องสอง' }]);
        const overview = await read('get_overview', { channel: 'ช่องสอง', days: 7 }), page = await get('/overview?creator=two&days=7');
        assert.equal(overview.channel, 'ช่องสอง');
        const figures = (report: any) => report.accounts.map((a: any) => [a.account.platform, a.followersChange, a.viewGains.views, a.posts.published, a.posts.views, a.posts.engagement_rate, a.daily.map((day: any) => day.views)]);
        assert.deepEqual(figures(overview), figures(page));
        assert.equal(overview.accounts[0].posts.views, '500');

        const { clips, total } = await read('search_clips', { channel: 'one', search: 'ขนมปัง', platforms: ['tiktok'] });
        assert.deepEqual([total, clips[0].id, clips[0].views, 'covers' in clips[0]], [1, 'tiktok-a', '400', false]);
        assert.ok(clips[0].caption.length < 170);
        assert.match(clips[0].published_at, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
        assert.ok((await read('get_clip', { id: 'tiktok-a' })).caption.length > 300, 'one clip keeps its whole caption');

        const today = reportingDate(new Date(Date.now() - 3 * 86400_000));
        const month = await read('get_calendar', { channel: 'one', year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
        assert.deepEqual([month.clips.length, 'yearClips' in month], [1, false]);
        assert.ok((await read('get_insights', { channel: 'one' })).groups.length.length > 0);

        const unknown = await use('get_overview', { channel: 'three' });
        assert.equal(unknown.isError, true, 'an unknown channel is refused, not answered with the first one');
        assert.match(unknown.text, /one \(ช่องหนึ่ง\)/);
        assert.deepEqual([(await use('get_overview', { channel: 'one', from: '2026-01-02', to: '2026-01-01' })).isError, (await use('get_clip', { id: '../creators' })).isError], [true, true]);
        assert.ok(sql.every(text => !/\b(insert|update|delete)\b/i.test(text) || text.includes('api_rate_limits')));
    });
});
