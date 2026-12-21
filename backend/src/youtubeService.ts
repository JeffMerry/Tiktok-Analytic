import express from 'express';
import { Pool } from 'pg';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseQuery } from './config/db';
import { hostedAccessBasis, readHostedYouTubeConfig, verifyHostedYouTubeTarget } from './collectors/youtubeHosted';
import { createStagingCollectorsRouter } from './routes/stagingCollectors';
import { onStage } from './multiplatform/v2SyncStore';
import { createStagingScheduler } from './collectors/stagingScheduler';
import { StagingCollection } from './collectors/stagingCollection';
import { YouTubeCollector } from './collectors/youtubeCollector';
import { createYtDlp } from './collectors/ytDlp';

export function createHostedYouTubeApi(options: Parameters<typeof createStagingCollectorsRouter>[0] & { hostedAccountId: string }) {
    const app = express();
    app.disable('x-powered-by');
    app.use('/api/v2/analytics', createStagingCollectorsRouter(options));
    return app;
}

async function main() {
    const [mode, ...extra] = process.argv.slice(2);
    if (extra.length || (mode !== 'api' && mode !== 'worker' && mode !== 'once')) throw Error('HOSTED_YOUTUBE_INVALID_COMMAND');
    const config = readHostedYouTubeConfig(process.env, mode === 'api' ? 'reader' : 'worker');
    const pool = new Pool(config.pg);
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        const client = await pool.connect();
        try {
            client.on('error', stop);
            const query: DatabaseQuery = (sql, parameters) => client.query(sql, parameters);
            const binding = await verifyHostedYouTubeTarget(query, config);
            const verified = async () => {
                const current = await verifyHostedYouTubeTarget(query, config);
                if (current.workspaceId !== binding.workspaceId || current.accountId !== binding.accountId ||
                    current.handle !== binding.handle || current.policyId !== binding.policyId) throw Error('HOSTED_YOUTUBE_BINDING_CHANGED');
            };
            const waitForStop = () => stopped.signal.aborted ? Promise.resolve()
                : new Promise<void>(resolve => stopped.signal.addEventListener('abort', () => resolve(), { once: true }));
            if (mode === 'api') {
                const read = <T>(work: (readQuery: DatabaseQuery) => Promise<T>) => onStage(query, async () => {
                    await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
                    try { await verified(); return await work(query); }
                    finally { await query('ROLLBACK'); }
                });
                const app = createHostedYouTubeApi({ workspaceId: binding.workspaceId, hostedAccountId: binding.accountId, token: config.token, read });
                const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
                    const listener = app.listen(config.port, '127.0.0.1', () => resolve(listener));
                    listener.once('error', reject);
                });
                console.log(JSON.stringify({ service: 'youtube-preview-api', port: config.port }));
                await waitForStop();
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
                return;
            }

            const executable = process.env.YOUTUBE_YTDLP_EXECUTABLE;
            if (!executable || !path.isAbsolute(executable)) throw Error('HOSTED_YOUTUBE_EXTRACTOR_REQUIRED');
            if (!(await query('SELECT pg_try_advisory_lock(72613138::bigint) AS acquired')).rows[0]?.acquired) throw Error('HOSTED_YOUTUBE_WORKER_ALREADY_RUNNING');
            const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'youtube-hosted-'));
            try {
                const runner = createYtDlp({ executable, cwd });
                const collector = new StagingCollection(query, binding, {
                    collector: new YouTubeCollector(runner.extract, true), policyId: binding.policyId, version: await runner.version(),
                }, undefined, true, hostedAccessBasis);
                const accounts = [{ binding, collection: {
                    run: async (...args: Parameters<typeof collector.run>) => {
                        try { await verified(); }
                        catch (error) { stop(); throw error; }
                        return collector.run(...args);
                    },
                } }];
                const log = (cycle: unknown) => console.log(JSON.stringify(cycle));
                const scheduleError = () => console.error('HOSTED_YOUTUBE_SCHEDULE_FAILED');
                const regular = createStagingScheduler(query, accounts, {
                    limit: mode === 'once' ? 1 : 2, onCycle: log, onError: scheduleError,
                });
                const rotation = createStagingScheduler(query, accounts, { oldVideos: true, limit: 10, onCycle: log, onError: scheduleError });
                try {
                    if (mode === 'once') {
                        const cycle = await regular.runNow();
                        log(cycle);
                        if (cycle.skipped || cycle.accounts.some(account => account.error)) process.exitCode = 1;
                    } else {
                        await regular.start();
                        await rotation.start();
                        log({ service: 'youtube-preview-worker', daily: regular.nextRun(), oldVideos: rotation.nextRun() });
                        await waitForStop();
                    }
                } finally { await Promise.all([regular.stop(), rotation.stop()]); }
            } finally { await fs.rmdir(cwd).catch(() => {}); }
        } finally { client.release(); }
    } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        await pool.end();
    }
}

if (require.main === module) main().catch(error => {
    const code = error instanceof Error && /^HOSTED_YOUTUBE_[A-Z_]+$/.test(error.message) ? error.message : 'HOSTED_YOUTUBE_START_FAILED';
    console.error(code);
    process.exitCode = 1;
});
