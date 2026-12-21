import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { CollectorError, type CollectorErrorCode } from './types';

export type Extract = (url: string, request: { listLimit: number } | { video: true } | { archive: true }) => Promise<unknown>;

interface RunnerOptions {
    executable: string;
    cwd: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    spawnProcess?: (file: string, args: string[], options: SpawnOptions) => ChildProcess;
}

function classify(stderr: string, code: number | null): CollectorErrorCode | undefined {
    if (/sign in to confirm|(?:log in|log into|login|authentication) (?:is )?required|log into an account that has access|confirm (?:you(?:'re| are) not a bot|your age)|captcha|verification (?:required|challenge)|challenge solving failed|private (?:video|account)|(?:video|account) is private|access denied|HTTP Error (?:401|403)\b/i.test(stderr)) {
        return 'ACCESS_DENIED';
    }
    if (/HTTP Error 429\b|too many requests/i.test(stderr)) return 'RATE_LIMIT';
    if (code === 0) return undefined;
    if (/this channel does not have a (?:videos|shorts|streams) tab/i.test(stderr)) return 'ARCHIVE_TAB_MISSING';
    if (/account does not have any videos|(?:video|channel|account|user) (?:is )?not found|channel does not exist|page (?:is not available|not found)|video unavailable|HTTP Error 404\b/i.test(stderr)) {
        return 'UNAVAILABLE';
    }
    if (/could not (?:connect|resolve)|name resolution|getaddrinfo|timed out|connection (?:reset|refused|aborted)|network is unreachable|HTTP Error 5\d\d\b|CERTIFICATE_VERIFY_FAILED|WinError 10013/i.test(stderr)) {
        return 'NETWORK_ERROR';
    }
    return 'EXTRACTOR_FAILED';
}

function stopProcess(pid: number) {
    if (process.platform === 'win32') {
        const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
        const killDirectly = () => {
            try { process.kill(pid, 'SIGKILL'); } catch { /* Process already exited. */ }
        };
        const killer = spawn(path.join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
            shell: false, windowsHide: true, stdio: 'ignore',
        });
        killer.once('error', killDirectly);
        killer.once('exit', code => { if (code !== 0) killDirectly(); });
    } else {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* Process group already exited. */ }
    }
}

export function createYtDlp({ executable, cwd, timeoutMs = 30_000, maxOutputBytes = 2 * 1024 * 1024,
    spawnProcess = spawn }: RunnerOptions) {
    if (!path.isAbsolute(executable) || !path.isAbsolute(cwd)) {
        throw new TypeError('yt-dlp executable and working directory must be absolute paths');
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) {
        throw new RangeError('yt-dlp limits must be positive integers');
    }
    let active = false;
    async function run(args: string[]): Promise<string> {
        if (active) throw new CollectorError('PROCESS_BUSY');
        active = true;
        try {
            return await new Promise<string>((resolve, reject) => {
                const child = spawnProcess(executable, ['--ignore-config', ...args], {
                    cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
                const stdout: Buffer[] = [], stderr: Buffer[] = [];
                let size = 0;
                let failure: CollectorErrorCode | undefined;
                const abort = (reason: CollectorErrorCode) => {
                    if (failure) return;
                    failure = reason;
                    if (child.pid !== undefined) stopProcess(child.pid);
                };
                const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
                    if (failure) return;
                    size += chunk.length;
                    if (size > maxOutputBytes) abort('OUTPUT_LIMIT');
                    else chunks.push(chunk);
                };
                const timer = setTimeout(() => abort('PROCESS_TIMEOUT'), timeoutMs);
                child.stdout?.on('data', collect(stdout));
                child.stderr?.on('data', collect(stderr));
                child.once('error', () => { failure ??= 'PROCESS_START'; });
                child.once('close', code => {
                    clearTimeout(timer);
                    const classified = failure ?? classify(Buffer.concat(stderr).toString('utf8'), code);
                    if (classified) reject(new CollectorError(classified));
                    else resolve(Buffer.concat(stdout).toString('utf8'));
                });
            });
        } finally {
            active = false;
        }
    }

    const extract: Extract = async (url, request) => {
        const selection = 'archive' in request ? ['--flat-playlist', '--abort-on-error'] : 'listLimit' in request
            ? ['--flat-playlist', '--playlist-end', String(request.listLimit)]
            : ['--no-playlist'];
        const output = await run([
            '--simulate', '--dump-single-json', '--no-cache-dir', '--no-plugin-dirs', '--no-remote-components',
            '--no-cookies', '--no-cookies-from-browser', '--no-js-runtimes',
            '--retries', '0', '--extractor-retries', '0', '--socket-timeout', '10', ...selection, '--', url,
        ]);
        try { return JSON.parse(output) as unknown; }
        catch { throw new CollectorError('INVALID_JSON'); }
    };
    return { extract, version: async () => (await run(['--version'])).trim() };
}
