import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { TikTokCollector } from '../src/collectors/tiktokCollector';
import { YouTubeCollector } from '../src/collectors/youtubeCollector';
import { createYtDlp, type Extract } from '../src/collectors/ytDlp';

const tikTokId = '7510000000000000000';
const youtubeId = 'jNQXAC9IVRw';
const tikTokAccountId = 'MS4wLjABAAAA_example';
const youtubeAccountId = 'UC1234567890123456789012';

test('TikTok discovery deduplicates IDs and preserves the platform account ID', async () => {
    const extract: Extract = async (url, options) => {
        assert.equal(url, 'https://www.tiktok.com/@tiktok');
        assert.deepEqual(options, { listLimit: 4 });
        return { id: tikTokAccountId, title: 'tiktok', entries: [{ id: tikTokId }, null, { id: tikTokId }] };
    };
    const result = await new TikTokCollector(extract).discoverVideos('@tiktok', 4);
    assert.equal(result.account.externalAccountId, tikTokAccountId);
    assert.equal(result.account.displayName, null);
    assert.deepEqual(result.account.audience, { value: null, status: 'not_returned' });
    assert.deepEqual(result.videos, [{ platform: 'tiktok', externalVideoId: tikTokId }]);
});

test('TikTok details distinguish zero, missing fields, shares and saves', async () => {
    const collector = new TikTokCollector(async (url, options) => {
        assert.equal(url, `https://www.tiktok.com/@tiktok/video/${tikTokId}`);
        assert.deepEqual(options, { video: true });
        return { id: tikTokId, channel_id: tikTokAccountId, uploader: 'tiktok', timestamp: 1_700_000_000,
            duration: 12.45, view_count: 0, like_count: null, repost_count: 8, save_count: '9007199254740993' };
    });
    const result = await collector.getVideoDetails('tiktok', tikTokId);
    assert.equal(result.externalAccountId, tikTokAccountId);
    assert.equal(result.durationMs, 12_450);
    assert.equal(result.publishedAt, '2023-11-14T22:13:20.000Z');
    assert.deepEqual(result.metrics, {
        views: { value: '0', status: 'exact' },
        likes: { value: null, status: 'not_returned' },
        comments: { value: null, status: 'not_returned' },
        shares: { value: '8', status: 'exact' },
        saves: { value: '9007199254740993', status: 'exact' },
    });
});

test('YouTube discovery and account lookup keep subscribers and channel ID separate from handle', async () => {
    const collector = new YouTubeCollector(async (url, request) => {
        assert.equal(url, 'https://www.youtube.com/@jawed/videos');
        assert.ok('listLimit' in request && [1, 2].includes(request.listLimit));
        return { channel: 'jawed', uploader_id: '@jawed', channel_id: youtubeAccountId,
            channel_follower_count: 5_000_000, entries: [{ id: youtubeId }] };
    });
    const result = await collector.discoverVideos('@jawed', 2);
    assert.deepEqual(result.videos, [{ platform: 'youtube', externalVideoId: youtubeId }]);
    assert.equal(result.account.externalAccountId, youtubeAccountId);
    assert.equal(result.account.audienceKind, 'subscribers');
    assert.deepEqual(result.account.audience, { value: '5000000', status: 'rounded' });
    assert.deepEqual(await collector.getAccount('jawed'), result.account);
});

test('YouTube details preserve date-only precision and mark unsupported counters', async () => {
    const collector = new YouTubeCollector(async (url, options) => {
        assert.equal(url, `https://www.youtube.com/watch?v=${youtubeId}`);
        assert.deepEqual(options, { video: true });
        return { id: youtubeId, channel_id: youtubeAccountId, uploader_id: '@jawed',
            upload_date: '20050423', view_count: 42, like_count: 0, comment_count: Number.MAX_SAFE_INTEGER + 1 };
    });
    const result = await collector.getVideoDetails('jawed', youtubeId);
    assert.equal(result.publishedAt, null);
    assert.equal(result.publishedDate, '2005-04-23');
    assert.deepEqual(result.metrics, {
        views: { value: '42', status: 'exact' },
        likes: { value: '0', status: 'precision_unknown' },
        comments: { value: null, status: 'not_returned' },
        shares: { value: null, status: 'unsupported' },
        saves: { value: null, status: 'unsupported' },
    });
});

test('invalid handles, IDs and discovery limits fail before invoking the extractor', async () => {
    const unexpected = async () => assert.fail('extract should not run');
    const tiktok = new TikTokCollector(unexpected);
    const youtube = new YouTubeCollector(unexpected);
    for (const handle of ['', '@@jawed', 'https://example.com', '../../x', 'x?y=1', 'one two']) {
        await assert.rejects(tiktok.getAccount(handle), { code: 'INVALID_HANDLE' });
        await assert.rejects(youtube.getAccount(handle), { code: 'INVALID_HANDLE' });
    }
    await assert.rejects(youtube.getVideoDetails('jawed', '--no-simulate'), { code: 'INVALID_VIDEO_ID' });
    await assert.rejects(tiktok.discoverVideos('tiktok', 31), { code: 'INVALID_LIMIT' });
});

test('mismatched IDs and account handles fail validation', async () => {
    const wrongId = new YouTubeCollector(async () => ({ id: 'anotherId01' }));
    await assert.rejects(wrongId.getVideoDetails('jawed', youtubeId), { code: 'UNEXPECTED_METADATA' });
    const wrongOwner = new TikTokCollector(async () => ({ id: tikTokId, uploader: 'another' }));
    await assert.rejects(wrongOwner.getVideoDetails('tiktok', tikTokId), { code: 'UNEXPECTED_METADATA' });
});

function fakeRunner(program: string, limits: { timeoutMs?: number; maxOutputBytes?: number } = {}) {
    return createYtDlp({
        executable: process.execPath, cwd: path.resolve('.'), ...limits,
        spawnProcess: (file, args, options) => {
            assert.equal(options.shell, false);
            assert.ok(args.includes('--ignore-config'));
            return spawn(file, ['-e', program, '--', ...args], options);
        },
    });
}

const url = 'https://www.youtube.com/@jawed/videos';
const discovery = { listLimit: 10 };

test('runner invokes a real subprocess with metadata-only arguments and parses JSON', async () => {
    const runner = fakeRunner('console.log(JSON.stringify(process.argv.slice(1)))');
    const args = await runner.extract(url, discovery) as string[];
    assert.ok(args.includes('--simulate'));
    assert.ok(args.includes('--no-cache-dir'));
    assert.ok(args.includes('--flat-playlist'));
    assert.ok(!args.includes('--no-simulate'));
    assert.deepEqual(args.slice(-4), ['--playlist-end', '10', '--', url]);
});

test('runner rejects malformed JSON without leaking stdout or stderr', async () => {
    await assert.rejects(fakeRunner('console.log("private{")').extract(url, discovery), {
        code: 'INVALID_JSON', message: 'INVALID_JSON',
    });
});

test('runner times out, rejects simultaneous work and can run again after cleanup', async () => {
    const runner = fakeRunner('if (process.argv.includes("--version")) console.log("test"); else setInterval(() => {}, 100)',
        { timeoutMs: 500 });
    const pending = runner.extract(url, discovery);
    await assert.rejects(runner.version(), { code: 'PROCESS_BUSY' });
    await assert.rejects(pending, { code: 'PROCESS_TIMEOUT' });
    assert.equal(await runner.version(), 'test');
});

test('runner bounds stdout and stderr combined', async () => {
    const runner = fakeRunner('console.log("x".repeat(500)); console.error("y".repeat(550));', { maxOutputBytes: 1024 });
    await assert.rejects(runner.extract(url, discovery), { code: 'OUTPUT_LIMIT' });
});

test('runner prioritizes verification and access failures even when JSON was printed', async () => {
    for (const message of ["Sign in to confirm you're not a bot", 'HTTP Error 403', 'This video is private']) {
        const runner = fakeRunner(`console.log("{}"); console.error(${JSON.stringify(message)});`);
        await assert.rejects(runner.extract(url, discovery), { code: 'ACCESS_DENIED' });
    }
});

test('runner distinguishes a missing channel, a rate limit and a network failure', async () => {
    const samples = [
        ['HTTP Error 404: Not Found', 'UNAVAILABLE'],
        ['HTTP Error 429: Too Many Requests', 'RATE_LIMIT'],
        ['Failed to establish a new connection: [WinError 10013]', 'NETWORK_ERROR'],
    ];
    for (const [message, code] of samples) {
        const runner = fakeRunner(`console.error(${JSON.stringify(message)}); process.exitCode = 1;`);
        await assert.rejects(runner.extract(url, discovery), { code });
    }
});
