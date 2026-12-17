import { readSecurityConfig } from './security';
import { readSyncConfig } from './syncConfig';
import {readAdmissionMode} from './syncAdmission';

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
    if ((env.SYNC_WRITER_MODE ?? 'legacy') !== 'legacy' || (env.DATA_READER_MODE ?? 'legacy') !== 'legacy') {
        throw new Error('Invalid production data mode: v2 production runtime is not enabled');
    }
    if (env.STAGING_RUN_ID || env.STAGING_ROOT) throw new Error('Invalid production configuration: staging target markers are not allowed');
    for (const key of ['DATABASE_URL', 'RAPIDAPI_KEY', 'RAPIDAPI_HOST', 'ALLOWED_ORIGINS', 'SYNC_SCHEDULER_MODE', 'TRUST_PROXY_HOPS']) {
        if (!env[key]) throw new Error(`Missing ${key}`);
    }
    const config = readSecurityConfig(env), sync = readSyncConfig(env);
    if(readAdmissionMode(env.SYNC_ADMISSION_MODE)==='paused'&&sync.schedulerMode!=='off') throw new Error('Invalid maintenance configuration: paused admission requires scheduler off');
    const validToken = (token: string) => token.length >= 32 && token.length <= 256 && !/\s/.test(token) && !/replace|your[_-]|change[_-]me|placeholder/i.test(token);
    if (!validToken(config.syncToken)) throw new Error('SYNC_API_TOKEN must be a private random token of at least 32 characters');
    if (sync.schedulerMode === 'external' && (!validToken(config.cronToken) || config.cronToken === config.syncToken)) throw new Error('External scheduling requires a distinct CRON_API_TOKEN');
    if (config.syncLimit < 1 || config.backfillLimit < 1 || config.cronLimit < 1) throw new Error('Production rate limits must be positive');
    const api = productionUrl(env.PUBLIC_API_URL, 'PUBLIC_API_URL');
    if (api.pathname !== '/api' && api.pathname !== '/api/') throw new Error('PUBLIC_API_URL must end in /api');
    for (const origin of config.allowedOrigins) productionUrl(origin, 'ALLOWED_ORIGINS');
    return { publicApiUrl: api.toString().replace(/\/$/, ''), allowedOrigins: config.allowedOrigins, schedulerMode: sync.schedulerMode };
}
