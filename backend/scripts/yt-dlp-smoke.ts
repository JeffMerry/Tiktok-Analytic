import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { TikTokCollector } from '../src/collectors/tiktokCollector';
import { CollectorError, type Collector, type Platform } from '../src/collectors/types';
import { createYtDlp } from '../src/collectors/ytDlp';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';

const errorCode = (error: unknown) => error instanceof CollectorError ? error.code : 'SMOKE_FAILED';

async function sample(platform: Platform, handle: string, collector: Collector) {
    const startedAt = Date.now();
    let networkRetries = 0;
    async function attempt<T>(work: () => Promise<T>) {
        try { return await work(); }
        catch (error) {
            if (errorCode(error) !== 'NETWORK_ERROR') throw error;
            networkRetries++;
            await wait(750);
            return work();
        }
    }

    let discovery;
    try {
        discovery = await attempt(() => collector.discoverVideos(handle, 10));
        if (!discovery.videos.length) throw new CollectorError('UNAVAILABLE');
    } catch (error) {
        return { platform, handle, ok: false, discoveryError: errorCode(error), networkRetries, elapsedMs: Date.now() - startedAt };
    }

    const details = [];
    let passed = 0;
    for (const { externalVideoId } of discovery.videos.slice(0, 2)) {
        try {
            const result = await attempt(() => collector.getVideoDetails(handle, externalVideoId));
            const expectedAccountId = discovery.account.externalAccountId;
            const ownerMatches = expectedAccountId && result.externalAccountId
                ? expectedAccountId === result.externalAccountId
                : result.accountHandle?.toLowerCase() === handle.toLowerCase();
            if (!ownerMatches) throw new CollectorError('UNEXPECTED_METADATA');
            details.push({
                externalVideoId, canonicalUrl: result.canonicalUrl, ownerMatches,
                titleReturned: result.title !== null, descriptionReturned: result.description !== null,
                thumbnailReturned: result.thumbnailUrl !== null, publishedAt: result.publishedAt,
                publishedDate: result.publishedDate, durationMs: result.durationMs,
                fetchedAt: result.fetchedAt, metrics: result.metrics,
            });
            passed++;
        } catch (error) {
            const code = errorCode(error);
            details.push({ externalVideoId, error: code });
            if (code === 'ACCESS_DENIED' || code === 'RATE_LIMIT') break;
        }
    }
    return {
        platform, handle, ok: passed === Math.min(discovery.videos.length, 2),
        account: discovery.account, videoIds: discovery.videos.map(video => video.externalVideoId),
        details, networkRetries, elapsedMs: Date.now() - startedAt,
    };
}

async function main() {
    const [executable, ...extra] = process.argv.slice(2);
    if (!executable || !path.isAbsolute(executable) || extra.length) {
        throw new Error('Usage: tsx scripts/yt-dlp-smoke.ts <absolute path to official yt-dlp executable>');
    }
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'yt-dlp-standalone-'));
    try {
        const runner = createYtDlp({ executable, cwd });
        const version = await runner.version();
        const results = [
            await sample('tiktok', 'tiktok', new TikTokCollector(runner.extract)),
            await sample('youtube', 'jawed', new YouTubeCollector(runner.extract)),
        ];
        const createdFiles = (await readdir(cwd)).length;
        console.log(JSON.stringify({ version, createdFiles, results }, null, 2));
        if (createdFiles !== 0 || results.some(result => !result.ok)) process.exitCode = 1;
    } finally {
        if (!(await readdir(cwd)).length) await rmdir(cwd);
        else console.error(`Smoke-test working directory retained for inspection: ${cwd}`);
    }
}

main().catch(error => {
    console.error(error instanceof CollectorError ? error.code : error instanceof Error ? error.message : 'SMOKE_FAILED');
    process.exitCode = 1;
});
