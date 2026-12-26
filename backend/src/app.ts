import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import db, { type Database } from './config/db';
import { createAnalyticsRouter } from './routes/analytics';
import { createSyncRouter, type PlatformSyncs } from './routes/sync';
import { createSocialRouter } from './routes/social';
import { createMcpRouter } from './routes/mcp';
import { startCronJobs } from './services/scheduler';
import { checkSyncSchema } from './checkSyncSchema';
import { RateLimiter, rateGuard, readSecurityConfig, requireToken, type SecurityConfig } from './services/security';
import { validateProductionConfig } from './services/productionConfig';
import type { SyncService } from './services/syncService';

dotenv.config();

export function createApplication(database: Database, sync: Pick<SyncService, 'start' | 'status' | 'config'>,
    security: SecurityConfig = readSecurityConfig(), platforms: PlatformSyncs = {}) {
    const application = express();
    const query = database.query;
    const limiter = new RateLimiter(query);
    application.disable('x-powered-by');
    application.set('trust proxy', security.trustProxyHops);
    application.use(cors({ origin: (origin, callback) => callback(null, !origin || security.allowedOrigins.includes(origin)),
        methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] }));
    application.use(express.json({ limit: '8kb' }));
    application.use('/api/analytics', rateGuard(limiter, 'analytics-read', 180));
    application.use('/api/analytics', createAnalyticsRouter(query, { limiter, cacheMaxAgeSeconds: 86400 }));
    application.use('/api/social', rateGuard(limiter, 'analytics-read', 180));
    application.use('/api/social', createSocialRouter(query));
    application.use('/api/mcp', rateGuard(limiter, 'mcp', 60), requireToken(security.mcpToken), createMcpRouter());
    application.use('/api', createSyncRouter(sync, security, limiter, platforms));
    application.get('/health', async (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const result = await query<{ now: string }>('SELECT NOW()');
            // The deploy script (.github/scripts/activate-release.cjs) requires dataMode 'legacy'.
            res.json({ status: 'OK', db_time: result.rows[0].now, schedulerMode: sync.config.schedulerMode, dataMode: 'legacy',
                ...(/^[a-f0-9]{40}$/.test(process.env.RELEASE_SHA || '') ? { releaseSha: process.env.RELEASE_SHA } : {}) });
        } catch { res.status(503).json({ status: 'Error', message: 'Database unavailable' }); }
    });
    return application;
}

if (require.main === module) {
    Promise.resolve().then(async () => {
        if (process.env.NODE_ENV === 'production') validateProductionConfig();
        const { syncService, syncServices } = await import('./services/syncRuntime');
        await checkSyncSchema(db.query);
        startCronJobs({ ...syncServices, config: syncService.config }, db.query);
        const port = Number(process.env.PORT || 5001), host = process.env.HOST || '127.0.0.1';
        createApplication(db, syncService, readSecurityConfig(), syncServices).listen(port, host, () => console.log(`TikTok Analytics Backend runs on http://${host}:${port}`));
    }).catch(() => {
        console.error('Startup failed. Check database migrations and scheduler configuration.');
        process.exitCode = 1;
    });
}
