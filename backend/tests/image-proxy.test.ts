import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'http';
import { createImageProxyRouter, followImage, imageUrl, publicAddress, publicAddresses, ProxyResponse } from '../src/services/imageProxy';
import type { DatabaseQuery } from '../src/config/db';

const hosts = ['tiktokcdn-eu.com'];
test('image URL allowlist rejects protocols, userinfo, misleading suffixes and nonstandard ports', () => {
    assert.ok(imageUrl('https://p16.tiktokcdn-eu.com/image.jpg?sign=abc', hosts));
    for (const value of ['http://p16.tiktokcdn-eu.com/x', 'file:///etc/passwd', 'https://tiktokcdn-eu.com.evil.com/x',
        'https://evil.com/tiktokcdn-eu.com', 'https://user@p16.tiktokcdn-eu.com/x', 'https://p16.tiktokcdn-eu.com:444/x',
        'https://127.0.0.1/x', 'https://[::1]/x', 'https://p16.tiktokcdn-eu.com/x#fragment']) assert.throws(() => imageUrl(value, hosts));
});

test('public address checks block private, metadata, mapped, reserved and mixed DNS answers', async () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1',
        '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1']) assert.equal(publicAddress(address), false, address);
    assert.equal(publicAddress('8.8.8.8'), true);
    assert.equal(publicAddress('2606:4700:4700::1111'), true);
    await assert.rejects(publicAddresses('cdn', (async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]) as Parameters<typeof publicAddresses>[1]));
});

test('redirect targets are revalidated before any additional request', async () => {
    let calls = 0;
    await assert.rejects(followImage('https://p16.tiktokcdn-eu.com/a', hosts, async () => {
        calls++; return { status: 302, headers: { location: 'https://127.0.0.1/private' }, data: Buffer.alloc(0) };
    }));
    assert.equal(calls, 1);
    calls = 0;
    await assert.rejects(followImage('https://p16.tiktokcdn-eu.com/a', hosts, async () => {
        calls++; return { status: 302, headers: { location: '/a' }, data: Buffer.alloc(0) };
    }));
    assert.equal(calls, 4);
});

let server: Server, base: string, tracked = false, requests = 0;
let response: ProxyResponse = { status: 200, headers: { 'content-type': 'image/jpeg' }, data: Buffer.from([0xff, 0xd8, 0xff, 0]) };
before(async () => {
    const app = express();
    app.use(createImageProxyRouter((async () => ({ rows: tracked ? [{ video_id: 'one', username: 'demo', kind: 'video' }] : [] })) as DatabaseQuery,
        async () => { requests++; return response; }, { consume: async () => ({ allowed: true, retryAfter: 1, remaining: 1 }) }, hosts));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const address = server.address(); assert.ok(address && typeof address !== 'string'); base = `http://127.0.0.1:${address.port}`;
});
after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });

test('untracked images never trigger outbound traffic; tracked raster images get safe response headers', async () => {
    requests = 0; tracked = false;
    const url = base + '/proxy-image?url=' + encodeURIComponent('https://p16.tiktokcdn-eu.com/a');
    assert.equal((await fetch(url)).status, 404); assert.equal(requests, 0);
    tracked = true;
    const result = await fetch(url); assert.equal(result.status, 200); assert.equal(result.headers.get('cache-control'), 'public, max-age=86400');
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff'); assert.ok(result.headers.get('content-security-policy')?.includes('sandbox'));
});

test('HTML and SVG cannot be served as images', async () => {
    tracked = true;
    for (const type of ['text/html', 'image/svg+xml', 'image/jpeg']) {
        response = { status: 200, headers: { 'content-type': type }, data: Buffer.from('<svg/>') };
        assert.equal((await fetch(base + '/proxy-image?url=' + encodeURIComponent('https://p16.tiktokcdn-eu.com/a'))).status, 502);
    }
});

test('scoped lookup and disabled refresh never invoke legacy queries or metadata fetches', async () => {
    let calls=0, lookups=0;
    const app=express();
    app.use(createImageProxyRouter((async()=>{assert.fail('legacy query');}) as DatabaseQuery,
        async()=>{calls++;return calls===1 ? {status:403,headers:{},data:Buffer.alloc(0)} : {status:200,headers:{'content-type':'image/jpeg'},data:Buffer.from([0xff,0xd8,0xff])};},
        {consume:async()=>({allowed:true,retryAfter:1,remaining:1})},hosts,
        {refreshAllowed:false,cacheMaxAgeSeconds:0,lookup:async url=>{lookups++;return url.endsWith('/known')?{video_id:'one',username:'demo',kind:'video'}:null;}}));
    const local=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    try {
        const address=local.address();assert.ok(address&&typeof address!=='string');
        const endpoint=`http://127.0.0.1:${address.port}/proxy-image?url=`;
        assert.equal((await fetch(endpoint+encodeURIComponent('https://p16.tiktokcdn-eu.com/unknown'))).status,404);
        assert.equal(calls,0);
        assert.equal((await fetch(endpoint+encodeURIComponent('https://p16.tiktokcdn-eu.com/known'))).status,502);
        assert.equal(calls,1);assert.equal(lookups,2);
        const image=await fetch(endpoint+encodeURIComponent('https://p16.tiktokcdn-eu.com/known'));
        assert.equal(image.status,200);assert.equal(image.headers.get('cache-control'),'no-store');
    } finally {local.closeAllConnections();await new Promise<void>(resolve=>local.close(()=>resolve()));}
});
