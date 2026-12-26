import { createHash, timingSafeEqual } from 'crypto';
import type { RequestHandler } from 'express';
import type { DatabaseQuery } from '../config/db';
import db from '../config/db';

export interface SecurityConfig {
    syncToken: string;
    cronToken: string;
    /** Lets an AI assistant read the reports through /api/mcp; empty turns that endpoint off. */
    mcpToken: string;
    allowedOrigins: string[];
    trustProxyHops: number;
    syncLimit: number;
    backfillLimit: number;
    cronLimit: number;
}

export function readSecurityConfig(env: NodeJS.ProcessEnv = process.env): SecurityConfig {
    const integer = (name: string, fallback: number, max: number) => {
        if (env[name] === undefined) return fallback;
        if (!/^\d+$/.test(env[name]!) || Number(env[name]) < 0 || Number(env[name]) > max) throw new Error(`Invalid ${name}`);
        return Number(env[name]);
    };
    const allowedOrigins = (env.ALLOWED_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001').split(',').map(value => {
        const url = new URL(value.trim());
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid ALLOWED_ORIGINS');
        return url.origin;
    });
    return {
        syncToken: env.SYNC_API_TOKEN || '', cronToken: env.CRON_API_TOKEN || '', mcpToken: env.MCP_READ_TOKEN || '', allowedOrigins,
        trustProxyHops: integer('TRUST_PROXY_HOPS', 0, 2),
        syncLimit: integer('SYNC_RATE_LIMIT_PER_HOUR', 16, 60),
        backfillLimit: integer('BACKFILL_RATE_LIMIT_PER_HOUR', 2, 20),
        cronLimit: integer('CRON_RATE_LIMIT_PER_HOUR', 4, 24),
    };
}

export class RateLimiter {
    constructor(private query: DatabaseQuery = (text, params) => db.query(text, params)) {}
    async consume(scope: string, identity: string, limit: number, seconds: number) {
        const key = createHash('sha256').update(scope + ':' + identity).digest('hex');
        const result = await this.query<{ hits: number; retry_after: number }>(`
            WITH expired AS (
                DELETE FROM api_rate_limits WHERE (bucket_key,window_start) IN (
                    SELECT bucket_key,window_start FROM api_rate_limits WHERE expires_at<clock_timestamp() LIMIT 100
                )
            ), counted AS (
                INSERT INTO api_rate_limits(bucket_key,window_start,hits,expires_at)
                VALUES($1,to_timestamp(FLOOR(EXTRACT(EPOCH FROM clock_timestamp())/$2::int)*$2::int),1,
                    to_timestamp((FLOOR(EXTRACT(EPOCH FROM clock_timestamp())/$2::int)+1)*$2::int))
                ON CONFLICT(bucket_key,window_start) DO UPDATE SET hits=LEAST(api_rate_limits.hits+1,1000000)
                RETURNING hits,expires_at
            ) SELECT hits,GREATEST(1,CEIL(EXTRACT(EPOCH FROM expires_at-clock_timestamp())))::int AS retry_after FROM counted`, [key, seconds]);
        const row = result.rows[0];
        return { allowed: row.hits <= limit, retryAfter: row.retry_after, remaining: Math.max(0, limit - row.hits) };
    }
}

export function rateGuard(limiter: Pick<RateLimiter, 'consume'>, scope: string, limit: number, seconds = 60,
    identity: (req: Parameters<RequestHandler>[0]) => string = req => req.ip || req.socket.remoteAddress || 'unknown'): RequestHandler {
    return async (req, res, next) => {
        try {
            const result = await limiter.consume(scope, identity(req), limit, seconds);
            if (!result.allowed) {
                res.setHeader('Retry-After', result.retryAfter);
                res.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'เรียกใช้งานบ่อยเกินไป กรุณาลองใหม่ภายหลัง' });
                return;
            }
            next();
        } catch {
            res.status(503).json({ success: false, code: 'SECURITY_UNAVAILABLE', message: 'ตรวจสิทธิ์การใช้งานไม่สำเร็จ กรุณาลองใหม่ภายหลัง' });
        }
    };
}

export function requireToken(expected: string): RequestHandler {
    return (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        if (expected.length < 32) {
            res.status(503).json({ success: false, code: 'AUTH_NOT_CONFIGURED', message: 'ยังไม่ได้ตั้งค่ารหัสผู้ดูแลบนเซิร์ฟเวอร์' });
            return;
        }
        const header = req.headers.authorization;
        const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
        const digest = (value: string) => createHash('sha256').update(value).digest();
        if (!supplied || supplied.length > 512 || !timingSafeEqual(digest(supplied), digest(expected))) {
            res.setHeader('WWW-Authenticate', 'Bearer');
            res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: 'กรุณาระบุรหัสผู้ดูแลที่ถูกต้อง' });
            return;
        }
        next();
    };
}
