import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStagingScheduler, STAGING_COLLECTOR_CRON, STAGING_OLD_VIDEOS_CRON, type StagingCycle } from '../src/collectors/stagingScheduler';
import { createYtDlp } from '../src/collectors/ytDlp';
import type { StageBinding } from '../src/collectors/stagingCollection';
import type { DatabaseQuery } from '../src/config/db';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { resolveStagePaths } from '../src/multiplatform/stagingPaths';
import { accounts, collectorStageRoot, liveCollections, prepareCollectorStage } from './collector-staging';

async function scheduledAccounts(query: DatabaseQuery, stageRoot: string): Promise<StageBinding[]> {
    const defaults = await accounts(query);
    const workspaceId = defaults[0].workspaceId;
    const configPath = path.join(stageRoot, 'collector-scheduler-accounts.json');
    const configuration = await fs.readFile(configPath, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '[]';
        throw error;
    });
    const additional: unknown = JSON.parse(configuration);
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    if (!Array.isArray(additional) || additional.some(id => typeof id !== 'string' || !uuid.test(id))) {
        throw new Error('Additional staging accounts must be an array of UUIDs');
    }
    const ids = [...new Set<string>(additional)].filter(id => !defaults.some(account => account.accountId === id));
    if (!ids.length) return defaults;
    const result = await query<{ id: string; platform: StageBinding['platform']; current_handle: string }>(`
        SELECT id,platform,current_handle FROM analytics_v2.platform_accounts
        WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND identity_status='verified' AND current_handle IS NOT NULL
        ORDER BY platform,current_handle,id`, [workspaceId, ids]);
    if (result.rows.length !== ids.length) throw new Error('Additional staging account does not belong to the verified workspace');
    return [...defaults, ...result.rows.map(row => ({ workspaceId, accountId: row.id, platform: row.platform, handle: row.current_handle }))];
}

async function main() {
    const [runId, executable, flag, ...extra] = process.argv.slice(2);
    if (!runId || !/^collector-integration-[a-z0-9-]+$/.test(runId) || !executable || !path.isAbsolute(executable) ||
        (flag && flag !== '--smoke' && flag !== '--catch-up') || extra.length) {
        throw new Error('Usage: tsx scripts/collector-scheduler.ts <collector-integration-run-id> <absolute yt-dlp path> [--smoke|--catch-up]');
    }
    const smoke = flag === '--smoke';
    const stage = await openVerifiedStage(collectorStageRoot, { runId });
    const { stageRoot } = resolveStagePaths(collectorStageRoot, runId);
    let cwd: string | undefined;
    let scheduler: ReturnType<typeof createStagingScheduler> | undefined;
    let rotationScheduler: ReturnType<typeof createStagingScheduler> | undefined;
    try {
        if (!smoke) {
            // This session holds the singleton lock until it closes, including between ticks.
            const lock = await stage.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(72613138::bigint) acquired');
            if (!lock.rows[0]?.acquired) throw new Error('Local collector scheduler is already running for this staging database');
        }
        cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-dlp-local-scheduler-'));
        await prepareCollectorStage(stage.query);
        const bindings = await scheduledAccounts(stage.query, stageRoot);
        const rotationBinding = bindings.find(binding => binding.platform === 'youtube' && binding.handle === 'jjayallday');
        const rotation = rotationBinding && { accountId: rotationBinding.accountId, workerDays: 9 };
        const collections = await liveCollections(stage.query, bindings, createYtDlp({ executable, cwd }), true, rotation);
        const schedule = smoke ? '*/5 * * * * *' : STAGING_COLLECTOR_CRON;
        let last: StagingCycle | undefined;
        let resolveDone!: () => void;
        const done = new Promise<void>(resolve => { resolveDone = resolve; });
        const stop = () => resolveDone();
        scheduler = createStagingScheduler(stage.query, collections, {
            schedule,
            onCycle(cycle) {
                last = cycle;
                console.log(JSON.stringify(cycle));
                if (smoke) resolveDone();
            },
            onError() {
                console.error('Local collector scheduler tick failed');
                if (smoke) resolveDone();
            },
        });
        if (rotation && !smoke) {
            rotationScheduler = createStagingScheduler(stage.query,
                collections.filter(item => item.binding.accountId === rotation.accountId), {
                    oldVideos: true, limit: 10,
                    onCycle: cycle => console.log(JSON.stringify({ oldVideosCycle: cycle })),
                    onError: () => console.error('Local old-video rotation tick failed'),
                });
        }
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        const durationMs = smoke ? 150_000 : (rotation?.workerDays ?? 2) * 24 * 60 * 60 * 1000;
        const stopsAt = new Date(Date.now() + durationMs);
        const timeout = setTimeout(resolveDone, durationMs);
        try {
            await scheduler.start();
            await rotationScheduler?.start();
            console.log(JSON.stringify({
                localStage: stage.identity.database, schedule, timezone: 'Asia/Bangkok', smoke,
                nextRun: scheduler.nextRun(), stopsAt, accounts: bindings.map(({ platform, handle }) => ({ platform, handle })),
                ...(rotationScheduler ? { rotation: { account: rotationBinding?.handle, schedule: STAGING_OLD_VIDEOS_CRON,
                    nextRun: rotationScheduler.nextRun(), limit: 10 } } : {}),
            }));
            if (flag === '--catch-up') {
                try { console.log(JSON.stringify({ catchUp: await scheduler.runNow() })); }
                catch { console.error('Local collector startup catch-up failed; automatic schedule remains active'); }
                if (rotationScheduler) {
                    try { console.log(JSON.stringify({ oldVideosCatchUp: await rotationScheduler.runNow() })); }
                    catch { console.error('Local old-video startup catch-up failed; automatic schedule remains active'); }
                }
            }
            await done;
        } finally {
            clearTimeout(timeout);
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
        }
        if (smoke) {
            await scheduler.stop();
            scheduler = undefined;
            const passed = Boolean(last && !last.skipped && last.accounts.length === collections.length && last.accounts.every(account => !account.error));
            const createdFiles = (await fs.readdir(cwd)).length;
            const reportFile = path.join(stageRoot, `collector-scheduler-live-${Date.now()}.json`);
            await fs.writeFile(reportFile, JSON.stringify({ passed: passed && !createdFiles, schedule, createdFiles, cycle: last }, null, 2));
            console.log(JSON.stringify({ passed, createdFiles, reportFile }));
            if (!passed || createdFiles) process.exitCode = 1;
        }
    } finally {
        try { await Promise.all([scheduler?.stop(), rotationScheduler?.stop()]); }
        finally {
            await stage.close();
            if (cwd && !(await fs.readdir(cwd)).length) await fs.rmdir(cwd);
        }
    }
}

main().catch(() => {
    console.error('Local collector scheduler failed. Check the verified staging run and binary path.');
    process.exitCode = 1;
});
