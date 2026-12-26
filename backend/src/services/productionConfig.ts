import { readSecurityConfig } from './security';
import { readSyncConfig } from './syncConfig';
import { apifySettings } from './apifySettings';

export function productionUrl(value: string | undefined, label: string) {
    if (!value) throw new Error(`Missing ${label}`);
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port
        || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(url.hostname)
        || url.hostname === 'localhost' || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname)
        || /^[\d.[\]:]+$/.test(url.hostname) || /(?:^|\.)example\.(?:com|org|net)$/.test(url.hostname)) throw new Error(`Invalid ${label}: a public HTTPS URL is required`);
    return url;
}

export function validateProductionConfig(env: NodeJS.ProcessEnv = process.env) {
    const publicTikTok = env.TIKTOK_COLLECTOR === 'public';
    if (env.TIKTOK_COLLECTOR && !['public', 'rapidapi'].includes(env.TIKTOK_COLLECTOR)) throw new Error('Invalid TIKTOK_COLLECTOR');
    if (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_URL) {
        if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set together');
        productionUrl(env.SUPABASE_URL, 'SUPABASE_URL');
    }
    if (env.TIKTOK_PUBLIC_FALLBACK && !['0', '1'].includes(env.TIKTOK_PUBLIC_FALLBACK)) throw new Error('Invalid TIKTOK_PUBLIC_FALLBACK');
    const required = ['DATABASE_URL', 'ALLOWED_ORIGINS', 'SYNC_SCHEDULER_MODE', 'TRUST_PROXY_HOPS', ...(publicTikTok ? [] : ['RAPIDAPI_KEY', 'RAPIDAPI_HOST'])];
    for (const key of required) {
        if (!env[key]) throw new Error(`Missing ${key}`);
    }
    const config = readSecurityConfig(env), sync = readSyncConfig(env);
    const validToken = (token: string) => token.length >= 32 && token.length <= 256 && !/\s/.test(token) && !/replace|your[_-]|change[_-]me|placeholder/i.test(token);
    if (!validToken(config.syncToken)) throw new Error('SYNC_API_TOKEN must be a private random token of at least 32 characters');
    if (sync.schedulerMode === 'external' && (!validToken(config.cronToken) || config.cronToken === config.syncToken)) throw new Error('External scheduling requires a distinct CRON_API_TOKEN');
    // Optional: without it AI assistants cannot connect. It is handed to other people, so it must never open the admin routes.
    if (config.mcpToken && (!validToken(config.mcpToken) || [config.syncToken, config.cronToken].includes(config.mcpToken))) throw new Error('MCP_READ_TOKEN must be a distinct private random token of at least 32 characters');
    if (config.syncLimit < 1 || config.backfillLimit < 1 || config.cronLimit < 1) throw new Error('Production rate limits must be positive');
    const api = productionUrl(env.PUBLIC_API_URL, 'PUBLIC_API_URL');
    if (api.pathname !== '/api' && api.pathname !== '/api/') throw new Error('PUBLIC_API_URL must end in /api');
    for (const origin of config.allowedOrigins) productionUrl(origin, 'ALLOWED_ORIGINS');
    // Optional: without it the YouTube collector is off and YouTube pages show the last stored data until it expires.
    if (env.YOUTUBE_API_KEY && !/^[A-Za-z0-9_-]{20,100}$/.test(env.YOUTUBE_API_KEY)) throw new Error('Invalid YOUTUBE_API_KEY');
    // Optional: without it Instagram and Facebook are not synced.
    if (env.APIFY_TOKEN && !/^apify_api_[A-Za-z0-9]{20,80}$/.test(env.APIFY_TOKEN)) throw new Error('Invalid APIFY_TOKEN');
    apifySettings(env);
    return { publicApiUrl: api.toString().replace(/\/$/, ''), allowedOrigins: config.allowedOrigins, schedulerMode: sync.schedulerMode };
}
