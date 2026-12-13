import express, { Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import db from './config/db';
import analyticsRouter from './routes/analytics';
import { createSyncRouter } from './routes/sync';
import { startCronJobs } from './services/scheduler';
import { syncService } from './services/syncRuntime';
import { checkSyncSchema } from './checkSyncSchema';
import { RateLimiter, rateGuard, readSecurityConfig } from './services/security';
import { validateProductionConfig } from './services/productionConfig';

dotenv.config();
export const app = express();
const security = readSecurityConfig();
app.disable('x-powered-by');
app.set('trust proxy', security.trustProxyHops);
app.use(cors({ origin: (origin, callback) => callback(null, !origin || security.allowedOrigins.includes(origin)),
    methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '8kb' }));
app.use('/api/analytics', rateGuard(new RateLimiter(), 'analytics-read', 180));
app.use('/api/analytics', analyticsRouter);
app.use('/api', createSyncRouter());
app.get('/health', async (_req: Request, res: Response) => {
    try {
        const result = await db.query('SELECT NOW()');
        res.json({ status: 'OK', db_time: result.rows[0].now, schedulerMode: syncService.config.schedulerMode });
    } catch {
        res.status(503).json({ status: 'Error', message: 'Database unavailable' });
    }
});

if (require.main === module) {
    Promise.resolve().then(() => {
        if (process.env.NODE_ENV === 'production') validateProductionConfig();
        return checkSyncSchema();
    }).then(() => {
        // Validate the schedule before opening the HTTP port.
        startCronJobs();
        const port = Number(process.env.PORT || 5001);
        const host = process.env.HOST || '127.0.0.1';
        app.listen(port, host, () => console.log(`TikTok Analytics Backend runs on http://${host}:${port}`));
    }).catch(() => {
        console.error('Startup failed. Check database migrations and scheduler configuration.');
        process.exitCode = 1;
    });
}
