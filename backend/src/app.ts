import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { createLegacyAnalyticsRouter } from './routes/analytics';
import { createAnalyticsV2Router,type AnalyticsV2Options } from './routes/analyticsV2';
import {createStagedServingRouter} from './routes/stagedServing';
import {createStagedServingStatusRouter} from './routes/stagedServingStatus';
import {createStagingMonitoringRouter} from './routes/stagingMonitoring';
import { createSyncRouter } from './routes/sync';
import { startCronJobs } from './services/scheduler';
import { checkSyncSchema } from './checkSyncSchema';
import { RateLimiter, rateGuard, readSecurityConfig, type SecurityConfig } from './services/security';
import { validateProductionConfig } from './services/productionConfig';
import { getDataRuntime, type DataRuntime } from './ops/dataRuntime';
import { requireWorkspaceContext } from './multiplatform/workspaceContext';

dotenv.config();
/** All consumers share one verified database. Staging APIs require an operator token. */
export function createApplication(runtime: DataRuntime, security: SecurityConfig = readSecurityConfig(),options:{serving?:AnalyticsV2Options}={}) {
    const application = express();
    const query: typeof runtime.database.query = (sql, params) => runtime.database.query(sql, params);
    const limiter = new RateLimiter(query);
    application.disable('x-powered-by');
    application.set('trust proxy', security.trustProxyHops);
    application.use(cors({ origin: (origin, callback) => callback(null, !origin || security.allowedOrigins.includes(origin)),
        methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Workspace-Id'] }));
    application.use(express.json({ limit: '8kb' }));
    if (runtime.mode !== 'legacy') application.use('/api', requireWorkspaceContext({
        SYNC_API_TOKEN: security.syncToken, DEFAULT_WORKSPACE_ID: runtime.binding?.workspaceId }));
    if (runtime.mode === 'staging-v2') {
        if(runtime.serving){
            application.use('/api/serving/analytics',rateGuard(limiter,'serving-read',180),createStagedServingRouter(runtime,security,options.serving));
            application.use('/api/serving',createStagedServingStatusRouter(runtime,security));
        }
        if(runtime.monitoring)application.use('/api/staging/monitoring',createStagingMonitoringRouter(runtime,security));
        application.use('/api/analytics', (_req, res) => {
            res.status(409).json({ status: 'Error', code: 'READER_VERSION_REQUIRED', message: 'Use the staged v2 analytics API' });
        });
        application.use('/api/v2/analytics', createAnalyticsV2Router(runtime, security));
    } else {
        application.use('/api/analytics', rateGuard(limiter, 'analytics-read', 180));
        application.use('/api/analytics', createLegacyAnalyticsRouter(query, {
            limiter, refreshAllowed: runtime.mode === 'legacy' && runtime.metadataRefreshAllowed !== false, boundUsername: runtime.binding?.username,
            cacheMaxAgeSeconds: runtime.mode === 'legacy' ? 86400 : 0,
        }));
    }
    application.use('/api', createSyncRouter(runtime.sync, security, limiter));
    application.get('/health', async (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const result = await query('SELECT NOW()');
            res.json({ status: 'OK', db_time: result.rows[0].now, schedulerMode: runtime.config.schedulerMode, dataMode: runtime.mode,
                ...(/^[a-f0-9]{40}$/.test(process.env.RELEASE_SHA || '') ? {releaseSha: process.env.RELEASE_SHA} : {}),
                ...(runtime.serving?{servingEnabled:true}:{}),
            });
        } catch { res.status(503).json({ status: 'Error', message: 'Database unavailable' }); }
    });
    return application;
}
export const app = express();
let initialized: Promise<ReturnType<typeof createApplication>> | undefined;
app.use((req, res, next) => {
    initialized ??= getDataRuntime().then(runtime => createApplication(runtime));
    void initialized.then(application => application(req, res, next)).catch(() => {
        res.status(503).json({ status: 'Error', message: 'Data runtime unavailable' });
    });
});
if (require.main === module) {
    Promise.resolve().then(async () => {
        if (process.env.NODE_ENV === 'production') validateProductionConfig();
        const runtime = await getDataRuntime();
        const query: typeof runtime.database.query = (sql, params) => runtime.database.query(sql, params);
        await checkSyncSchema(query);
        startCronJobs(runtime.sync, query);
        const port = Number(process.env.PORT || 5001), host = process.env.HOST || '127.0.0.1';
        app.listen(port, host, () => console.log(`TikTok Analytics Backend runs on http://${host}:${port}`));
    }).catch(() => {
        console.error('Startup failed. Check database migrations and scheduler configuration.');
        process.exitCode = 1;
    });
}
