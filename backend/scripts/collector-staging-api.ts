import express from 'express';
import type { DatabaseQuery } from '../src/config/db';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { onStage } from '../src/multiplatform/v2SyncStore';
import { createLegacyAnalyticsRouter } from '../src/routes/analytics';
import { createStagingCollectorsRouter } from '../src/routes/stagingCollectors';
import { createStagingCollectorReader } from '../src/collectors/stagingReader';
import { parseDays } from '../src/services/reporting';
import { SyncStore } from '../src/services/syncStore';
import { collectorStageRoot } from './collector-staging';

async function main() {
    const [runId, ...extra] = process.argv.slice(2);
    const token = process.env.STAGING_COLLECTOR_API_TOKEN;
    const port = process.env.STAGING_COLLECTOR_API_PORT ?? '5013';
    if (!runId || !/^collector-integration-[a-z0-9-]+$/.test(runId) || extra.length ||
        !token || token.length < 32 || token.length > 512 || /\s/.test(token) || !/^50(?:0[1-9]|[1-9][0-9])$/.test(port)) {
        throw new Error('Invalid local collector API configuration');
    }
    const stage = await openVerifiedStage(collectorStageRoot, { runId });
    try {
        const workspaces = await stage.query<{ id: string }>(`
            SELECT id FROM analytics_v2.workspaces WHERE name='Collector staging experiment'`);
        if (workspaces.rows.length !== 1) throw new Error('Expected one collector workspace');
        const workspaceId = workspaces.rows[0].id;
        const query: DatabaseQuery = (text, params) => onStage(stage.query, () => stage.query(text, params));
        const read = <T>(work: (db: DatabaseQuery) => Promise<T>) => onStage(stage.query, async () => {
            await stage.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            try {
                await stage.query("SET LOCAL statement_timeout = '5s'");
                const result = await work(stage.query);
                await stage.query('COMMIT');
                return result;
            } catch (error) {
                await stage.query('ROLLBACK');
                throw error;
            }
        });
        const app = express();
        app.disable('x-powered-by');
        app.get('/health', async (_req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            try {
                await query('SELECT 1');
                res.json({ status: 'OK', dataMode: 'staging-collectors', schedulerMode: 'off' });
            } catch { res.status(503).json({ status: 'Error' }); }
        });
        app.use('/api/v2/analytics', createStagingCollectorsRouter({ workspaceId, token, read }));
        app.get('/api/analytics/overview/jjayallday', async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            let days: number;
            try { days = parseDays(req.query.days); }
            catch { res.status(400).json({ status: 'Error', code: 'INVALID_PARAMETERS' }); return; }
            try {
                const data = await read(db => createStagingCollectorReader(db, workspaceId, new Date()).tiktokOverview('jjayallday', days));
                if (!data) { res.status(404).json({ status: 'Error', code: 'NOT_FOUND' }); return; }
                res.json({ status: 'Success', data });
            } catch { res.status(503).json({ status: 'Error', code: 'STAGING_REPORT_UNAVAILABLE' }); }
        });
        app.use('/api/analytics', createLegacyAnalyticsRouter(query, {
            refreshAllowed: false, cacheMaxAgeSeconds: 0, boundUsername: 'jjayallday',
        }));
        app.get('/api/sync/jjayallday', async (_req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            try {
                const status = await read(db => new SyncStore({ query: db, transaction: work => work(db) }).status('jjayallday'));
                res.json({ success: true, data: {
                    username: 'jjayallday', running: status.running,
                    lastSuccessfulAt: status.state?.last_successful_at ?? null,
                    lastFullScanAt: status.state?.last_sweep_completed_at ?? null,
                    olderScanPending: Boolean(status.state?.older_cursor),
                    latestRun: status.history[0] ?? null, history: status.history,
                    scheduler: { mode: 'off', schedule: '5 0 * * *', timeZone: 'Asia/Bangkok' },
                } });
            } catch { res.status(503).json({ success: false, code: 'SYNC_UNAVAILABLE' }); }
        });
        const server = app.listen(Number(port), '127.0.0.1');
        try {
            await new Promise<void>((resolve, reject) => {
                server.once('error', reject);
                server.once('listening', resolve);
            });
            console.log(`Local collector API listening on http://127.0.0.1:${port}`);
            await new Promise<void>(resolve => {
                const stop = () => {
                    process.off('SIGINT', stop);
                    process.off('SIGTERM', stop);
                    resolve();
                };
                process.once('SIGINT', stop);
                process.once('SIGTERM', stop);
            });
        } finally {
            if (server.listening) {
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        }
    } finally { await stage.close(); }
}

main().catch(() => {
    console.error('Local collector API failed. Verify the staging clone, collector workspace, token and port.');
    process.exitCode = 1;
});
