import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { StagingCollection, type StageBinding, type StageSource } from '../src/collectors/stagingCollection';
import { TikTokCollector } from '../src/collectors/tiktokCollector';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import { createTikwmFallback } from '../src/collectors/tikwmFallback';
import { createYtDlp } from '../src/collectors/ytDlp';
import { STAGING_VIEWS_COMPARISON_DAYS } from '../src/collectors/types';
import type { DatabaseQuery } from '../src/config/db';
import { inventory, verifyInventory } from '../src/multiplatform/backup';
import { openVerifiedStage } from '../src/multiplatform/stagingContext';
import { resolveStagePaths } from '../src/multiplatform/stagingPaths';
import { transaction } from '../src/multiplatform/tiktokWriter';
import { applyMigrations } from '../src/services/migrations';

export const collectorStageRoot = path.resolve(__dirname, '../..');
const root = collectorStageRoot;
const examples = [{ platform: 'tiktok', handle: 'tiktok' }, { platform: 'youtube', handle: 'jawed' }] as const;

export async function sourcePolicy(query: DatabaseQuery, provider: string, experiment: string, hours = 24,
    retentionDays = 1, requiredHours = 0) {
    const active = await query<{ id: string }>(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider=$1
        AND access_basis='local_staging' AND (policy_version=$2 OR policy_version LIKE $2||':%')
        AND retention_days=$3 AND expires_at>clock_timestamp()+make_interval(hours=>$4)
        ORDER BY expires_at DESC LIMIT 1`, [provider, experiment, retentionDays, requiredHours]);
    if (active.rows[0]) return active.rows[0].id;
    const result = await query<{ id: string }>(`INSERT INTO analytics_v2.source_policy_versions
        (provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference,expires_at)
        VALUES($1,'local_staging',$2,'["sync"]',$4,now(),now(),'Local collector experiment',now()+make_interval(hours=>$3)) RETURNING id`,
        [provider, `${experiment}:${randomUUID()}`, hours, retentionDays]);
    return result.rows[0].id;
}

export async function accounts(query: DatabaseQuery, workspaceName = 'Collector staging experiment') {
    return transaction(query, async () => {
        await query('SELECT pg_advisory_xact_lock(72613136)');
        const existing = await query<{ id: string }>('SELECT id FROM analytics_v2.workspaces WHERE name=$1', [workspaceName]);
        if (existing.rows.length) {
            assert.equal(existing.rows.length, 1);
            const workspaceId = existing.rows[0].id;
            const accounts = await query<{ account_id: string; platform: StageBinding['platform']; handle: string }>(
                'SELECT id account_id,platform,current_handle handle FROM analytics_v2.platform_accounts WHERE workspace_id=$1', [workspaceId]);
            // The scheduled examples can coexist with accounts collected manually in this workspace.
            return examples.map(({ platform, handle }) => {
                const row = accounts.rows.find(account => account.platform === platform && account.handle === handle);
                assert.ok(row);
                return { workspaceId, accountId: row.account_id, platform, handle };
            });
        }
        const workspace = await query<{ id: string }>('INSERT INTO analytics_v2.workspaces(name) VALUES($1) RETURNING id', [workspaceName]);
        const workspaceId = workspace.rows[0].id;
        const bindings: StageBinding[] = [];
        for (const { platform, handle } of examples) {
            const creator = await query<{ id: string }>(`INSERT INTO analytics_v2.creators(workspace_id,display_name)
                VALUES($1,$2) RETURNING id`, [workspaceId, handle]);
            const account = await query<{ id: string }>(`INSERT INTO analytics_v2.platform_accounts
                (workspace_id,creator_id,platform,current_handle,identity_status)
                VALUES($1,$2,$3,$4,'handle_only') RETURNING id`, [workspaceId, creator.rows[0].id, platform, handle]);
            bindings.push({ workspaceId, accountId: account.rows[0].id, platform, handle });
        }
        return bindings;
    });
}

export async function prepareCollectorStage(query: DatabaseQuery) {
    await applyMigrations(query);
    await transaction(query, async () => query(await fs.readFile(path.join(root, 'backend/staging/collector-schema.sql'), 'utf8')));
}

export async function liveCollections(query: DatabaseQuery, bindings: StageBinding[], runner: ReturnType<typeof createYtDlp>, scheduled = false,
    rotation?: { accountId: string; workerDays: number }) {
    const version = await runner.version();
    const policyName = bindings[0].workspaceId + (scheduled ? '-scheduler' : '');
    const hours = rotation ? (rotation.workerDays + 2) * 24 : scheduled ? 48 : 24;
    const minimumHours = rotation ? (rotation.workerDays + 1) * 24 : 0;
    const policyId = await sourcePolicy(query, 'yt_dlp', policyName, hours, 1, minimumHours);
    const historyDays = STAGING_VIEWS_COMPARISON_DAYS + 1;
    const historyPolicy = rotation ? await sourcePolicy(query, 'yt_dlp', `${policyName}-views-history`,
        (rotation.workerDays + historyDays + 1) * 24, historyDays, (rotation.workerDays + historyDays) * 24) : undefined;
    const tiktokReport = (binding: StageBinding) => scheduled && binding.platform === 'tiktok' && binding.handle === 'jjayallday';
    const reportDays = 91;
    const reportHours = (reportDays + (rotation?.workerDays ?? 2)) * 24;
    const reportPolicy = bindings.some(tiktokReport)
        ? await sourcePolicy(query, 'yt_dlp', `${policyName}-tiktok-report`, reportHours + 24, reportDays, reportHours) : undefined;
    let fallback: StageSource | undefined;
    let reportFallback: StageSource | undefined;
    const key = process.env.COLLECTOR_STAGING_RAPIDAPI_KEY;
    if (key) {
        const host = 'tiktok-scraper7.p.rapidapi.com';
        const client = axios.create({ baseURL: `https://${host}`, timeout: 15_000, maxRedirects: 0,
            maxContentLength: 2 * 1024 * 1024, headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': host } });
        const collector = createTikwmFallback(client);
        fallback = { collector, policyId: await sourcePolicy(query, 'tiktok_rapidapi', policyName, hours, 1, minimumHours) };
        if (reportPolicy) reportFallback = { collector, policyId: await sourcePolicy(query, 'tiktok_rapidapi',
            `${policyName}-tiktok-report`, reportHours + 24, reportDays, reportHours) };
    }
    return bindings.map(binding => {
        const collector = binding.platform === 'tiktok' ? new TikTokCollector(runner.extract) : new YouTubeCollector(runner.extract);
        const rotating = binding.accountId === rotation?.accountId;
        return {
            binding, collection: new StagingCollection(query, binding,
                { collector, policyId: (rotating ? historyPolicy : tiktokReport(binding) ? reportPolicy : undefined) ?? policyId, version },
                tiktokReport(binding) ? reportFallback : fallback, rotating),
        };
    });
}

async function counts(query: DatabaseQuery, { workspaceId, accountId }: StageBinding) {
    const result = await query<{ videos: number; profiles: number; snapshots: number; duplicate_days: number }>(`SELECT
        (SELECT count(*)::int FROM analytics_v2.publications WHERE workspace_id=$1 AND account_id=$2) videos,
        (SELECT count(*)::int FROM analytics_v2.account_observations WHERE workspace_id=$1 AND account_id=$2) profiles,
        (SELECT count(*)::int FROM analytics_v2.publication_observations WHERE workspace_id=$1 AND account_id=$2) snapshots,
        (SELECT count(*)::int FROM (SELECT publication_id,record_date FROM analytics_v2.publication_observations
            WHERE workspace_id=$1 AND account_id=$2 GROUP BY publication_id,record_date HAVING count(*)>1) duplicates) duplicate_days`,
        [workspaceId, accountId]);
    return result.rows[0];
}

async function main() {
    const [runId, executable, ...extra] = process.argv.slice(2);
    if (!runId || !/^collector-integration-[a-z0-9-]+$/.test(runId) || !executable || !path.isAbsolute(executable) || extra.length) {
        throw new Error('Usage: tsx scripts/collector-staging.ts <collector-integration-run-id> <absolute yt-dlp path>');
    }
    const stage = await openVerifiedStage(root, { runId });
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-dlp-collector-staging-'));
    const results = [];
    const stageRoot = resolveStagePaths(root, runId).stageRoot;
    const reportFile = path.join(stageRoot, `collector-integration-${Date.now()}.json`);
    let legacyUnchanged = false;
    let passed = false;
    try {
        const query = stage.query;
        await prepareCollectorStage(query);
        const before = await inventory(query);
        const runner = createYtDlp({ executable, cwd });
        for (const { binding, collection: service } of await liveCollections(query, await accounts(query), runner)) {
            const limit = 2;
            const beforeDiscovery = await counts(query, binding);
            const discovery = await service.run('discovery', limit);
            const afterDiscovery = await counts(query, binding);
            const discoveryRepeat = discovery.error ? null : await service.run('discovery', limit);
            const afterDiscoveryRepeat = await counts(query, binding);
            const daily = discoveryRepeat && !discoveryRepeat.error ? await service.run('daily', limit) : null;
            const afterDaily = await counts(query, binding);
            const dailyRepeat = daily && !daily.error ? await service.run('daily', limit) : null;
            const afterDailyRepeat = await counts(query, binding);
            results.push({ platform: binding.platform, beforeDiscovery, afterDiscovery, afterDiscoveryRepeat, afterDaily, afterDailyRepeat,
                discovery, discoveryRepeat, daily, dailyRepeat });
        }
        const publicOnly = (data: Awaited<ReturnType<typeof inventory>>) =>
            ({ ...data, tables: data.tables.filter(table => !table.name.replaceAll('"', '').startsWith('analytics_v2.')) });
        verifyInventory(publicOnly(before), publicOnly(await inventory(query)), true);
        legacyUnchanged = true;
        for (const result of results) {
            assert.equal(result.discovery.error, null, `${result.platform} discovery failed`);
            assert.ok(result.afterDiscovery.videos > 0);
            assert.equal(result.afterDiscovery.videos - result.beforeDiscovery.videos, result.discovery.discovered);
            assert.equal(result.discoveryRepeat?.discovered, 0);
            assert.equal(result.discoveryRepeat?.error, null);
            assert.deepEqual(result.afterDiscovery, result.afterDiscoveryRepeat);
            assert.equal(result.daily?.error, null);
            assert.equal(result.daily?.accountObservations, result.afterDaily.profiles - result.afterDiscovery.profiles);
            assert.equal(result.daily?.videoObservations, result.afterDaily.snapshots - result.afterDiscovery.snapshots);
            assert.ok(result.afterDaily.profiles > 0);
            assert.ok(result.afterDaily.snapshots > 0);
            assert.equal(result.dailyRepeat?.error, null);
            assert.equal(result.dailyRepeat?.accountObservations, 0);
            assert.equal(result.dailyRepeat?.videoObservations, 0);
            assert.deepEqual(result.afterDaily, result.afterDailyRepeat);
            assert.equal(result.afterDailyRepeat.duplicate_days, 0);
        }
        passed = true;
    } finally {
        await stage.close();
        const createdFiles = (await fs.readdir(cwd)).length;
        if (!createdFiles) await fs.rmdir(cwd);
        const report = { status: passed && !createdFiles ? 'passed' : 'failed', stage: stage.identity.database,
            scheduler: 'off', legacyUnchanged, createdFiles, results };
        await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ ...report, reportFile }, null, 2));
        if (createdFiles) process.exitCode = 1;
    }
}

if (require.main === module) main().catch(error => {
    console.error(error instanceof assert.AssertionError ? error.message : 'Local collector staging failed; check stage and report');
    process.exitCode = 1;
});
