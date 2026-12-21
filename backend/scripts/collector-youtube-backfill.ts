import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { DatabaseQuery } from '../src/config/db';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { resolveStagePaths } from '../src/multiplatform/stagingPaths';
import { reportingDate } from '../src/services/reporting';
import { StagingCollection, type StageBinding } from '../src/collectors/stagingCollection';
import { CollectorError, type Collector, type VideoDetails } from '../src/collectors/types';
import { createYtDlp } from '../src/collectors/ytDlp';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import type { YouTubeArchive } from '../src/collectors/youtubeArchive';
import { collectorStageRoot, sourcePolicy } from './collector-staging';

const handle = 'jjayallday';
const channelId = 'UCO-tPBsrgITlo9MrM2XjnnA';
const batchSize = 8;
const backfillLock = 72613139;
const terminalErrors = new Set(['ACCESS_DENIED', 'RATE_LIMIT']);

function readArchive(input: unknown): YouTubeArchive {
    const data = input as Partial<YouTubeArchive> | null;
    if (data?.handle !== handle || data.channelId !== channelId || !Array.isArray(data.videoIds) ||
        !data.videoIds.length || data.videoIds.some(id => typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) ||
        new Set(data.videoIds).size !== data.videoIds.length || !data.tabs ||
        !['videos', 'shorts', 'streams'].every(tab => Number.isSafeInteger(data.tabs?.[tab as keyof YouTubeArchive['tabs']]))) {
        throw new Error('Invalid public YouTube inventory');
    }
    return data as YouTubeArchive;
}

const code = (error: unknown) => error instanceof CollectorError ? error.code : 'BACKFILL_ERROR';

async function snapshot(query: DatabaseQuery, binding: StageBinding, ids: string[], date: string) {
    const { rows } = await query<{ id: string; observed: boolean; views: string | null; likes: string | null; comments: string | null }>(`
        SELECT p.external_publication_id id,o.id IS NOT NULL observed,o.views_count::text views,
            o.likes_count::text likes,o.comments_count::text comments
        FROM analytics_v2.publications p LEFT JOIN analytics_v2.publication_observations o
            ON o.workspace_id=p.workspace_id AND o.account_id=p.account_id AND o.publication_id=p.id
            AND o.observation_key='collector-daily' AND o.record_date=$4
        WHERE p.workspace_id=$1 AND p.account_id=$2 AND p.platform='youtube' AND p.external_publication_id=ANY($3::text[])`,
        [binding.workspaceId, binding.accountId, ids, date]);
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length, 'Archive contains duplicate daily observations');
    const observed = new Set(rows.filter(row => row.observed).map(row => row.id));
    return {
        listed: rows.length, observations: observed.size,
        views: rows.filter(row => row.views !== null).length, likes: rows.filter(row => row.likes !== null).length,
        comments: rows.filter(row => row.comments !== null).length,
        pending: ids.filter(id => !observed.has(id)),
    };
}

async function main() {
    const [runId, executable, inventoryPath, ...extra] = process.argv.slice(2);
    if (!runId || !/^collector-integration-[a-z0-9-]+$/.test(runId) || !executable || !path.isAbsolute(executable) ||
        !inventoryPath || !path.isAbsolute(inventoryPath) || extra.length) throw new Error('Expected local staging run, yt-dlp path and inventory path');
    const stageRoot = resolveStagePaths(collectorStageRoot, runId).stageRoot;
    const relative = path.relative(await fs.realpath(stageRoot), await fs.realpath(inventoryPath));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Inventory must be owned by this staging run');
    const archive = readArchive(JSON.parse(await fs.readFile(inventoryPath, 'utf8')));
    const stage = await openVerifiedStage(collectorStageRoot, { runId });
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'collector-youtube-backfill-'));
    const date = reportingDate();
    let report: Record<string, unknown> = { passed: false, date, channelId, total: archive.videoIds.length };
    const started = Date.now();
    const errors: { id: string; code: string }[] = [];
    const prepared = new Map<string, VideoDetails | CollectorError>();
    let blocked: string | null = null;
    let touched = 0, requests = 0, listInserted = 0, written = 0;
    const reportFile = path.join(stageRoot, `collector-youtube-backfill-${started}.json`);

    try {
        const query = stage.query;
        const lock = await query<{ acquired: boolean }>(`SELECT pg_try_advisory_lock($1::bigint) acquired`, [backfillLock]);
        if (!lock.rows[0].acquired) throw new Error('A local archive backfill is already active');
        const { rows } = await query<StageBinding>(`
            SELECT a.workspace_id AS "workspaceId",a.id AS "accountId",a.platform,a.current_handle AS handle
            FROM analytics_v2.platform_accounts a JOIN analytics_v2.workspaces w ON w.id=a.workspace_id
            WHERE w.name='Collector staging experiment' AND a.platform='youtube' AND a.current_handle=$1
                AND a.external_account_id=$2 AND a.identity_status='verified'`, [handle, channelId]);
        assert.equal(rows.length, 1);
        const binding = rows[0];
        const before = await snapshot(query, binding, archive.videoIds, date);
        report = { ...report, accountId: binding.accountId, before, catalog: archive.tabs };
        if (!before.pending.length) { report = { ...report, passed: true, after: before }; return; }

        const workers = await Promise.all([0, 1].map(async index => {
            const cwd = path.join(work, String(index));
            await fs.mkdir(cwd);
            const runner = createYtDlp({ executable, cwd });
            return { cwd, runner, collector: new YouTubeCollector(runner.extract) };
        }));
        const policyId = await sourcePolicy(query, 'yt_dlp', `${binding.workspaceId}-youtube-archive`);
        const account = { platform: 'youtube' as const, externalAccountId: channelId, handle, displayName: null,
            canonicalUrl: `https://www.youtube.com/@${handle}/videos`, audienceKind: 'subscribers' as const,
            audience: { value: null, status: 'not_returned' as const } };
        const collector: Collector = {
            getAccount: async () => account,
            discoverVideos: async () => { throw new Error('Backfill requires a verified inventory'); },
            getVideoDetails: async (_handle, id) => {
                const value = prepared.get(id);
                if (!value) throw new Error('Archive video was not prepared');
                if (value instanceof CollectorError) throw value;
                return value;
            },
        };
        const collection = new StagingCollection(query, binding, { collector, policyId, version: await workers[0].runner.version() });

        async function whenIdle<T extends { error: string | null }>(work: () => Promise<T>) {
            for (let attempt = 0; attempt < 60; attempt++) {
                let result: T | undefined;
                try { result = await work(); }
                catch (error) { if (code(error) !== 'PROCESS_BUSY') throw error; }
                if (result && result.error !== 'PROCESS_BUSY') return result;
                await wait(1000);
            }
            throw new CollectorError('PROCESS_BUSY');
        }
        const catalog = await whenIdle(() => collection.runBackfill({ catalog: {
            account, videos: archive.videoIds.map(externalVideoId => ({ platform: 'youtube', externalVideoId })),
        } }));
        if (catalog.error) throw new Error(`Archive catalog stopped: ${catalog.error}`);
        listInserted = catalog.discovered;
        console.log(JSON.stringify({ phase: 'catalog', total: archive.videoIds.length, inserted: listInserted, alreadyObserved: before.observations }));

        const pending = (await snapshot(query, binding, archive.videoIds, date)).pending;
        let consecutiveNetworkErrors = 0;
        for (let offset = 0; offset < pending.length && !blocked; offset += batchSize) {
            if (reportingDate() !== date) { blocked = 'DATE_CHANGED'; break; }
            const batch = pending.slice(offset, offset + batchSize);
            for (let index = 0; index < batch.length && !blocked; index += workers.length) {
                await Promise.all(batch.slice(index, index + workers.length).map(async (id, slot) => {
                    touched++;
                    try {
                        requests++;
                        prepared.set(id, await workers[slot].collector.getVideoDetails(handle, id));
                        consecutiveNetworkErrors = 0;
                    } catch (cause) {
                        const problem = code(cause);
                        errors.push({ id, code: problem });
                        if (terminalErrors.has(problem)) {
                            blocked = problem;
                            prepared.set(id, cause as CollectorError);
                        } else if (problem === 'NETWORK_ERROR' || problem === 'PROCESS_TIMEOUT') {
                            if (++consecutiveNetworkErrors >= 6) blocked = 'UPSTREAM_UNAVAILABLE';
                        }
                    }
                }));
            }
            const successful = batch.filter(id => prepared.has(id) && !(prepared.get(id) instanceof CollectorError));
            if (successful.length) {
                const saved = await whenIdle(() => collection.runBackfill({ videoIds: successful }));
                written += saved.videoObservations;
                if (saved.error) throw new Error(`Archive write stopped: ${saved.error}`);
            }
            const restrictedId = batch.find(id => prepared.get(id) instanceof CollectorError);
            if (restrictedId) await whenIdle(() => collection.runBackfill({ videoIds: [restrictedId] }));
            prepared.clear();
            if (offset % (batchSize * 3) === 0 || blocked || offset + batchSize >= pending.length) {
                console.log(JSON.stringify({ phase: 'details', touched, written, errors: errors.length, blocked, pendingAtStart: pending.length }));
            }
        }
        for (const worker of workers) assert.equal((await fs.readdir(worker.cwd)).length, 0, 'yt-dlp wrote unexpected files');
        const after = await snapshot(query, binding, archive.videoIds, date);
        report = { ...report, passed: after.pending.length === 0, after };
    } catch (cause) {
        report = { ...report, failure: cause instanceof Error ? cause.message : 'Backfill failed' };
    } finally {
        await stage.close();
        for (const name of await fs.readdir(work)) {
            const dir = path.join(work, name);
            if ((await fs.stat(dir)).isDirectory() && !(await fs.readdir(dir)).length) await fs.rmdir(dir);
        }
        if (!(await fs.readdir(work)).length) await fs.rmdir(work);
        report = { ...report, blocked, touched, requests, listInserted, written, errors, elapsedMs: Date.now() - started };
        await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ ...report, reportFile }));
        if (!report.passed) process.exitCode = 1;
    }
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Local YouTube backfill failed');
    process.exitCode = 1;
});
