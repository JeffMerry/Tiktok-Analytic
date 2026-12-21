import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { DatabaseQuery } from '../src/config/db';
import { StagingCollection, type StageBinding } from '../src/collectors/stagingCollection';
import { createStagingScheduler, type StagingCycle } from '../src/collectors/stagingScheduler';
import { TikTokCollector } from '../src/collectors/tiktokCollector';
import type { Extract } from '../src/collectors/ytDlp';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import { inventory, verifyInventory } from '../src/multiplatform/backup';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { resolveStagePaths } from '../src/multiplatform/stagingPaths';
import { reportingDate } from '../src/services/reporting';
import { accounts, collectorStageRoot, prepareCollectorStage, sourcePolicy } from './collector-staging';

const dates = [
    '2026-12-19T16:59:59.000Z', '2026-12-19T16:59:59.000Z',
    '2026-12-19T17:00:00.000Z', '2026-12-19T17:00:00.000Z',
];
const schedule = '* * * * * *';

async function totals(query: DatabaseQuery, workspaceId: string) {
    return (await query<{ platform: string; record_date: string; profiles: number; videos: number; publications: number; unique_videos: number }>(`
        SELECT a.platform,d.record_date::text,
          (SELECT count(*)::int FROM analytics_v2.account_observations o WHERE o.workspace_id=$1 AND o.account_id=a.id AND o.record_date=d.record_date) profiles,
          (SELECT count(*)::int FROM analytics_v2.publication_observations o WHERE o.workspace_id=$1 AND o.account_id=a.id AND o.record_date=d.record_date) videos,
          (SELECT count(DISTINCT o.publication_id)::int FROM analytics_v2.publication_observations o WHERE o.workspace_id=$1 AND o.account_id=a.id AND o.record_date=d.record_date) unique_videos,
          (SELECT count(*)::int FROM analytics_v2.publications p WHERE p.workspace_id=$1 AND p.account_id=a.id) publications
        FROM analytics_v2.platform_accounts a JOIN analytics_v2.collector_schedule_days d ON d.workspace_id=a.workspace_id AND d.account_id=a.id
        WHERE a.workspace_id=$1 ORDER BY a.platform,d.record_date`, [workspaceId])).rows;
}

function fixture(binding: StageBinding, date: () => Date, onFirstDiscovery: () => Promise<void>) {
    const tiktok = binding.platform === 'tiktok';
    const accountId = tiktok ? 'MS4wLjABAAAA_fixture' : 'UC4QobU6STFB0P71PMvOGN5A';
    const videos = tiktok ? ['7510000000000000000', '7510000000000000001'] : ['jNQXAC9IVRw', 'aaaaaaaaaaa'];
    const extract: Extract = async (url, request) => {
        if ('listLimit' in request) {
            await onFirstDiscovery();
            const available = tiktok || reportingDate(date()) === '2026-12-20' ? videos : videos.slice(0, 1);
            return { id: accountId, channel_id: accountId, uploader_id: '@jawed',
                entries: available.slice(0, request.listLimit).map(id => ({ id })) };
        }
        return { id: tiktok ? url.split('/').at(-1) : new URL(url).searchParams.get('v'),
            channel_id: accountId, uploader: 'tiktok', uploader_id: '@jawed', view_count: 100, like_count: 10 };
    };
    return tiktok ? new TikTokCollector(extract) : new YouTubeCollector(extract);
}

async function main() {
    const [runId, ...extra] = process.argv.slice(2);
    if (!runId || !/^collector-integration-scheduler-[a-z0-9-]+$/.test(runId) || extra.length) {
        throw new Error('Usage: tsx scripts/collector-scheduler-rehearsal.ts <collector-integration-scheduler-run-id>');
    }
    const stage = await openVerifiedStage(collectorStageRoot, { runId });
    const reportFile = path.join(resolveStagePaths(collectorStageRoot, runId).stageRoot, `collector-scheduler-rehearsal-${Date.now()}.json`);
    let otherStage: Awaited<ReturnType<typeof openVerifiedStage>> | undefined;
    let scheduler: ReturnType<typeof createStagingScheduler> | undefined;
    let competingScheduler: ReturnType<typeof createStagingScheduler> | undefined;
    const cycles: StagingCycle[] = [];
    let cronOverlaps = 0;
    let inProcessOverlap: string | null = null;
    let databaseOverlap: string | null = null;
    let legacyUnchanged = false;
    let rows: Awaited<ReturnType<typeof totals>> = [];
    let passed = false;
    let backendPids: number[] = [];
    try {
        const query = stage.query;
        await prepareCollectorStage(query);
        otherStage = await openVerifiedStage(collectorStageRoot, { runId });
        const pid = async (sql: DatabaseQuery) => (await sql<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0].pid;
        backendPids = [await pid(query), await pid(otherStage.query)];
        assert.notEqual(...backendPids as [number, number]);
        const before = await inventory(query);
        const bindings = await accounts(query, `Collector scheduler fixture ${randomUUID()}`);
        const workspaceId = bindings[0].workspaceId;
        const policyId = await sourcePolicy(query, 'yt_dlp', workspaceId);
        let time = new Date(dates[0]);
        let overlapAttempted = false;
        const checkOverlap = async () => {
            if (overlapAttempted) return;
            overlapAttempted = true;
            inProcessOverlap = (await scheduler!.runNow(time)).skipped;
            databaseOverlap = (await competingScheduler!.runNow(time)).skipped;
            await wait(1250);
        };
        const collections = (sql: DatabaseQuery, hook: () => Promise<void>) => bindings.map(binding => ({
            binding,
            collection: new StagingCollection(sql, binding, { collector: fixture(binding, () => time, hook), policyId, version: 'scheduler-fixture' }),
        }));
        competingScheduler = createStagingScheduler(otherStage.query, collections(otherStage.query, async () => {}));
        let done!: () => void;
        let fail!: (error: Error) => void;
        const completed = new Promise<void>((resolve, reject) => { done = resolve; fail = reject; });
        scheduler = createStagingScheduler(query, collections(query, checkOverlap), {
            schedule,
            reportingTime: () => { time = new Date(dates[Math.min(cycles.length, dates.length - 1)]); return time; },
            onCycle: cycle => { cycles.push(cycle); if (cycles.length === dates.length) done(); },
            onError: () => fail(new Error('Cron tick failed')),
            onOverlap: () => cronOverlaps++,
        });
        const timer = setTimeout(() => fail(new Error('Timed out waiting for cron ticks')), 30_000);
        try { await scheduler.start(); await completed; }
        finally { clearTimeout(timer); await scheduler.stop(); scheduler = undefined; }
        assert.equal(inProcessOverlap, 'IN_PROCESS_BUSY');
        assert.equal(databaseOverlap, 'DATABASE_BUSY');
        assert.ok(cronOverlaps > 0);
        assert.deepEqual(cycles.map(cycle => cycle.scheduledFor), dates);
        for (const [index, cycle] of cycles.entries()) {
            const repeat = index % 2 === 1;
            assert.equal(cycle.accounts.length, 2);
            for (const account of cycle.accounts) {
                assert.equal(account.error, null);
                assert.equal(account.discovery?.recordDate, reportingDate(new Date(dates[index])));
                assert.equal(account.daily?.recordDate, account.discovery?.recordDate);
                assert.equal(account.discovery?.skipped, repeat ? 'DISCOVERY_COMPLETE' : null);
                assert.equal(account.daily?.accountObservations, repeat ? 0 : 1);
                assert.equal(account.daily?.videoObservations, repeat ? 0 : account.platform === 'tiktok' || index === 2 ? 2 : 1);
                if (repeat) assert.equal(account.discovery?.discovered, 0);
            }
        }
        rows = await totals(query, workspaceId);
        assert.deepEqual(rows.map(row => [row.platform, row.record_date, row.profiles, row.videos, row.unique_videos, row.publications]), [
            ['tiktok', '2026-12-19', 1, 2, 2, 2], ['tiktok', '2026-12-20', 1, 2, 2, 2],
            ['youtube', '2026-12-19', 1, 1, 1, 2], ['youtube', '2026-12-20', 1, 2, 2, 2],
        ]);
        const publicOnly = (data: Awaited<ReturnType<typeof inventory>>) => ({ tables: data.tables.filter(table => table.name.startsWith('public.')) });
        verifyInventory(publicOnly(before), publicOnly(await inventory(query)), true);
        legacyUnchanged = true;
        passed = true;
    } finally {
        try { await scheduler?.stop(); await competingScheduler?.stop(); }
        finally { await otherStage?.close(); await stage.close(); }
        const report = { passed, stage: stage.identity.database, mode: 'real cron ticks with simulated Bangkok dates and synthetic metadata',
            schedule, backendPids, legacyUnchanged, cronOverlaps, inProcessOverlap, databaseOverlap, cycles, rows };
        await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ passed, legacyUnchanged, cronOverlaps, inProcessOverlap, databaseOverlap, rows, reportFile }, null, 2));
    }
}

main().catch(error => {
    console.error(error instanceof assert.AssertionError ? error.message : 'Local scheduler rehearsal failed; check the staging report');
    process.exitCode = 1;
});
