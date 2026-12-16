import axios from 'axios';
import { lookup } from 'dns/promises';
import { Agent } from 'https';
import type { LookupFunction } from 'net';
import * as ipaddr from 'ipaddr.js';
import { Router } from 'express';
import db, { DatabaseQuery } from '../config/db';
import { RateLimiter, rateGuard } from './security';

const defaultHosts = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'muscdn.com', 'tikwm.com'];
export function imageHosts(env: NodeJS.ProcessEnv = process.env) {
    const hosts = (env.IMAGE_PROXY_ALLOWED_HOSTS || defaultHosts.join(',')).split(',').map(host => host.trim().toLowerCase());
    if (hosts.some(host => !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host))) throw new Error('Invalid IMAGE_PROXY_ALLOWED_HOSTS');
    return hosts;
}

export function imageUrl(value: unknown, allowedHosts: string[]): URL {
    if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid image URL');
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || url.hash
        || !allowedHosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) throw new Error('Image host is not allowed');
    return url;
}

export function publicAddress(address: string) {
    return ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast';
}

export async function publicAddresses(hostname: string, resolve = lookup) {
    const addresses = await resolve(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(entry => !publicAddress(entry.address))) throw new Error('Non-public image address');
    return addresses;
}

export interface ProxyResponse { status: number; headers: Record<string, unknown>; data: Buffer }
export async function download(url: URL, signal = AbortSignal.timeout(12000)): Promise<ProxyResponse> {
    // Resolve once and pin the connection to validated addresses; proxies and automatic redirects stay disabled.
    const addresses = await publicAddresses(url.hostname);
    const pinnedLookup: LookupFunction = (_hostname, options, callback) => options.all
        ? callback(null, addresses)
        : callback(null, addresses[0].address, addresses[0].family);
    const agent = new Agent({ lookup: pinnedLookup });
    try {
        const response = await axios.get<Buffer>(url.toString(), {
            adapter: 'http', httpVersion: 1, proxy: false, httpsAgent: agent, maxRedirects: 0, signal,
            timeout: 8000, maxContentLength: 8 * 1024 * 1024, maxBodyLength: 8 * 1024 * 1024,
            responseType: 'arraybuffer', validateStatus: () => true,
            headers: { 'User-Agent': 'TikTok-Analytic/1.0', Referer: 'https://www.tiktok.com/' },
        });
        return { status: response.status, headers: response.headers, data: Buffer.from(response.data) };
    } finally { agent.destroy(); }
}

export async function followImage(value: string, hosts: string[], fetch = download, signal = AbortSignal.timeout(12000)) {
    let url = imageUrl(value, hosts);
    for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await fetch(url, signal);
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            if (redirects === 3 || typeof response.headers.location !== 'string') throw new Error('Invalid image redirect');
            url = imageUrl(new URL(response.headers.location, url).toString(), hosts);
            continue;
        }
        return response;
    }
    throw new Error('Too many image redirects');
}

export interface KnownImage { video_id: string | null; username: string; kind: 'video' | 'avatar' }
export function rasterImage(response: ProxyResponse) {
    const type = String(response.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
    const bytes = response.data;
    if (response.status !== 200 || bytes.byteLength > 8 * 1024 * 1024) return false;
    if (type === 'image/jpeg') return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (type === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (type === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'));
    if (type === 'image/webp') return bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
    if (type === 'image/avif') return bytes.subarray(4, 8).toString('ascii') === 'ftyp' && /avif|avis/.test(bytes.subarray(8, 32).toString('ascii'));
    return false;
}
export interface ImageProxyOptions { lookup?: (url: string) => Promise<KnownImage | null>; refreshAllowed?: boolean; cacheMaxAgeSeconds?: number }
export function createImageProxyRouter(query: DatabaseQuery = (text, params) => db.query(text, params), fetch = download,
    limiter: Pick<RateLimiter, 'consume'> = new RateLimiter(), hosts = imageHosts(), options: ImageProxyOptions = {}) {
    const cacheMaxAgeSeconds = options.cacheMaxAgeSeconds ?? 86400;
    if (!Number.isInteger(cacheMaxAgeSeconds) || cacheMaxAgeSeconds < 0 || cacheMaxAgeSeconds > 86400) throw new Error('Invalid image cache duration');
    const router = Router();
    router.get('/proxy-image', rateGuard(limiter, 'proxy-client', 120), rateGuard(limiter, 'proxy-global', 600, 60, () => 'all'), async (req, res) => {
        const requested = req.query.url;
        try { imageUrl(requested, hosts); }
        catch { res.status(400).send('Image URL is not allowed'); return; }
        try {
            const known = options.lookup ? null : await query<KnownImage>(`SELECT v.video_id,c.username,'video' AS kind FROM videos v JOIN channels c ON c.id=v.channel_id WHERE v.cover_url=$1
                UNION ALL SELECT NULL AS video_id,username,'avatar' AS kind FROM channels WHERE avatar_url=$1 LIMIT 1`, [requested]);
            const record = options.lookup ? await options.lookup(requested as string) : known?.rows[0];
            if (!record) { res.status(404).send('Image is not tracked'); return; }
            const signal = AbortSignal.timeout(12000);
            let response = await followImage(requested as string, hosts, fetch, signal);
            if (options.refreshAllowed !== false && [403, 404].includes(response.status)) {
                const metadataUrl = record.kind === 'video'
                    ? `https://www.tikwm.com/api/?url=${encodeURIComponent(`https://www.tiktok.com/@${record.username}/video/${record.video_id}`)}`
                    : `https://www.tikwm.com/api/user/info?unique_id=${encodeURIComponent(record.username)}`;
                const metadata = await fetch(new URL(metadataUrl), signal);
                if (metadata.status === 200 && metadata.data.byteLength <= 1024 * 1024) {
                    const body = JSON.parse(metadata.data.toString('utf8'));
                    const fresh = record.kind === 'video' ? body.data?.cover || body.data?.origin_cover : body.data?.user?.avatarMedium || body.data?.user?.avatar;
                    if (typeof fresh === 'string') {
                        imageUrl(fresh, hosts);
                        response = await followImage(fresh, hosts, fetch, signal);
                        if (rasterImage(response)) {
                            if (record.kind === 'video') await query('UPDATE videos SET cover_url=$1 WHERE video_id=$2', [fresh, record.video_id]);
                            else await query('UPDATE channels SET avatar_url=$1 WHERE username=$2', [fresh, record.username]);
                        }
                    }
                }
            }
            const contentType = String(response.headers['content-type'] || '');
            if (!rasterImage(response)) {
                res.status(502).send('Image unavailable'); return;
            }
            res.set({ 'Content-Type': contentType, 'Cache-Control': cacheMaxAgeSeconds === 0 ? 'no-store' : 'public, max-age=' + cacheMaxAgeSeconds, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
            res.send(response.data);
        } catch { res.status(502).send('Image unavailable'); }
    });
    return router;
}
