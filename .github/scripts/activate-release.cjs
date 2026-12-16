'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const tools = require('./verify-release-manifest.cjs');
const fail = code => { throw Error(code); };
function inside(root, target) { const relative = path.relative(root, path.resolve(target)); if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    fail('RELEASE_PATH_ESCAPED'); return path.resolve(target); }
function removePending(root, target) { inside(root, target); if (path.dirname(target) !== root || !path.basename(target).startsWith('pending-') || fs.lstatSync(target).isSymbolicLink())
    fail('UNSAFE_RELEASE_CLEANUP'); fs.rmSync(target, { recursive: true, force: true }); }
function json(file) { if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 4 * 1024 * 1024)
    fail('INVALID_RELEASE_RECORD'); return JSON.parse(fs.readFileSync(file, 'utf8')); }
function stamp(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))
    return NaN; const n = Date.parse(value); return Number.isFinite(n) && new Date(n).toISOString().slice(0, 19) === value.slice(0, 19) ? n : NaN; }
function verifyApproval(record, manifest, environmentFile, now) {
    tools.verifyReleaseManifest(record, manifest);
    if (record.status !== 'operator-approved' || record.environment !== 'production' || record.mode !== 'legacy' || typeof record.reviewer !== 'string' || !record.reviewer.trim() || !Number.isFinite(stamp(record.approvedAt)) || !Number.isFinite(stamp(record.expiresAt)) || stamp(record.approvedAt) > now || stamp(record.expiresAt) <= now || stamp(record.expiresAt) <= stamp(record.approvedAt))
        fail('RELEASE_APPROVAL_REQUIRED');
    if (record.environmentSha256 !== tools.hashFile(environmentFile))
        fail('RUNTIME_ENVIRONMENT_MISMATCH');
}
function extractArchive(archive, directory, manifest) {
    const files = manifest.files?.map(entry => entry.path);
    if (!files?.length)
        fail('INVALID_RELEASE_FILES');
    const list = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 }).trim().split(/\r?\n/);
    const verbose = execFileSync('tar', ['-tvzf', archive], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    if (verbose.split(/\r?\n/).filter(Boolean).some(line => !/^[-d]/.test(line) || /\s(?:->|link to)\s/.test(line)))
        fail('UNSAFE_ARCHIVE_ENTRY');
    const seen = new Set();
    for (const entry of list) {
        const name = entry.replace(/\/$/, '');
        if (!tools.releasePath(name) || seen.has(entry) || (!files.includes(name) && !files.some(file => file.startsWith(name + '/'))))
            fail('UNSAFE_ARCHIVE_ENTRY');
        seen.add(entry);
    }
    if (files.some(file => !seen.has(file)))
        fail('INCOMPLETE_ARCHIVE');
    execFileSync('tar', ['-xzf', archive, '-C', directory, '--no-same-owner', '--no-same-permissions'], { timeout: 30000, stdio: 'pipe' });
    tools.verifyPayload(directory, manifest);
}
function switchPointer(root, name, target) {
    inside(root, target);
    const current = inside(root, path.join(root, name)), temporary = inside(root, path.join(root, `${name}.next-${randomUUID()}`));
    if (fs.existsSync(current) && !fs.lstatSync(current).isSymbolicLink())
        fail('INVALID_RELEASE_POINTER');
    fs.symlinkSync(target, temporary, process.platform === 'win32' ? 'junction' : 'dir');
    try {
        if (process.platform === 'win32' && fs.existsSync(current)) {
            const saved = inside(root, path.join(root, `${name}.old-${randomUUID()}`));
            fs.renameSync(current, saved);
            try {
                fs.renameSync(temporary, current);
            }
            catch (error) {
                fs.renameSync(saved, current);
                throw error;
            }
            finally {
                if (fs.existsSync(saved))
                    fs.unlinkSync(saved);
            }
        }
        else
            fs.renameSync(temporary, current);
    }
    finally {
        if (fs.existsSync(temporary))
            fs.unlinkSync(temporary);
    }
}
const defaultRun = async (command, args, options) => { execFileSync(command, args, { ...options, stdio: 'pipe', timeout: 180000, windowsHide: true }); };
async function defaultHealth(sha) {
    for (let attempt = 0; attempt < 12; attempt++) {
        try {
            const response = await fetch('http://127.0.0.1:5001/health', { signal: AbortSignal.timeout(3000), redirect: 'error' });
            const body = await response.json();
            if (response.ok && body.status === 'OK' && body.dataMode === 'legacy' && body.releaseSha === sha)
                return;
        }
        catch { }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    fail('RELEASE_HEALTH_FAILED');
}
/** Only explicit CLI/approved operators may call this. Unit tests inject process and health hooks. */
async function activateRelease(options) {
    const root = fs.realpathSync(options.root), run = options.run ?? defaultRun, health = options.healthCheck ?? defaultHealth, clock = options.clock ?? Date.now;
    if (root === path.parse(root).root)
        fail('INVALID_RELEASE_ROOT');
    const releaseRoot = inside(root, path.join(root, 'releases')), archiveRoot = inside(root, path.join(root, 'archives'));
    for (const dir of [releaseRoot, archiveRoot]) {
        if (!fs.existsSync(dir) || fs.lstatSync(dir).isSymbolicLink())
            fail('RELEASE_BOOTSTRAP_REQUIRED');
    }
    const environmentFile = inside(root, options.environmentFile ?? path.join(root, 'runtime', '.env'));
    if (!environmentFile.startsWith(path.join(root, 'runtime') + path.sep))
        fail('INVALID_RUNTIME_ENVIRONMENT_PATH');
    if (fs.realpathSync(path.dirname(environmentFile)) !== path.join(root, 'runtime'))
        fail('INVALID_RUNTIME_ENVIRONMENT_PATH');
    const manifest = json(options.manifest), approval = json(options.approval);
    if (manifest.schemaVersion !== 1 || manifest.mode !== 'legacy' || manifest.sha !== options.sha)
        fail('RELEASE_SHA_MISMATCH');
    verifyApproval(approval, manifest, environmentFile, clock());
    if (tools.hashFile(options.archive) !== manifest.artifactSha256)
        fail('RELEASE_DIGEST_MISMATCH');
    const final = inside(root, path.join(releaseRoot, manifest.sha));
    if (fs.existsSync(final))
        fail('RELEASE_ALREADY_INSTALLED');
    const current = inside(root, path.join(root, 'current'));
    if (!fs.existsSync(current) || !fs.lstatSync(current).isSymbolicLink())
        fail('RELEASE_BOOTSTRAP_REQUIRED');
    const previous = fs.realpathSync(current);
    if (path.dirname(previous) !== releaseRoot || !/^[a-f0-9]{40}$/.test(path.basename(previous)))
        fail('INVALID_PREVIOUS_RELEASE');
    const previousManifest = json(path.join(previous, 'release-manifest.json'));
    tools.validateReleaseManifest(previousManifest);
    tools.validatePayloadManifest(previousManifest);
    if (previousManifest.sha !== path.basename(previous) || tools.hashFile(path.join(archiveRoot, previousManifest.sha + '.tar.gz')) !== previousManifest.artifactSha256)
        fail('PREVIOUS_ARTIFACT_UNVERIFIED');
    for (const entry of previousManifest.files ?? []) {
        if (!tools.releasePath(entry.path) || tools.hashFile(inside(previous, path.join(previous, entry.path))) !== entry.sha256)
            fail('PREVIOUS_ARTIFACT_UNVERIFIED');
    }
    const lock = inside(root, path.join(root, '.deploy.lock'));
    let lockFd;
    try {
        lockFd = fs.openSync(lock, 'wx');
    }
    catch {
        fail('DEPLOYMENT_ALREADY_RUNNING');
    }
    let pending, activationStarted = false, published = false;
    const processOptions = (cwd, releaseSha = manifest.sha) => ({ cwd, env: { ...process.env, RELEASE_SHA: releaseSha, TIKTOK_RUNTIME_ENV_FILE: environmentFile, EXPECTED_PUBLIC_API_URL: options.publicApiUrl, EXPECTED_FRONTEND_ORIGIN: options.frontendOrigin } });
    try {
        pending = fs.mkdtempSync(path.join(root, 'pending-'));
        extractArchive(options.archive, pending, manifest);
        await run('npm', ['ci', '--omit=dev', '--ignore-scripts'], processOptions(path.join(pending, 'backend')));
        await run(process.execPath, ['dist/productionPreflight.js'], processOptions(path.join(pending, 'backend')));
        tools.verifyPayload(pending, manifest, true);
        verifyApproval(approval, manifest, environmentFile, clock());
        fs.writeFileSync(path.join(pending, 'release-manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
        fs.copyFileSync(options.archive, path.join(archiveRoot, manifest.sha + '.tar.gz'), fs.constants.COPYFILE_EXCL);
        fs.copyFileSync(options.manifest, path.join(archiveRoot, manifest.sha + '.json'), fs.constants.COPYFILE_EXCL);
        inside(root, pending);
        inside(root, final);
        fs.renameSync(pending, final);
        pending = undefined;
        published = true;
        activationStarted = true;
        await run('pm2', ['startOrRestart', path.join(final, 'backend/ecosystem.config.cjs'), '--only', 'tiktok-analytics', '--update-env'], processOptions(path.join(final, 'backend')));
        await health(manifest.sha);
        switchPointer(root, 'previous', previous);
        switchPointer(root, 'current', final);
        await run('pm2', ['save'], processOptions(path.join(final, 'backend')));
        return { activated: true, sha: manifest.sha, previousSha: previousManifest.sha };
    }
    catch (error) {
        if (activationStarted) {
            try {
                await run('pm2', ['startOrRestart', path.join(previous, 'backend/ecosystem.config.cjs'), '--only', 'tiktok-analytics', '--update-env'], processOptions(path.join(previous, 'backend'), previousManifest.sha));
                await health(previousManifest.sha);
                switchPointer(root, 'current', previous);
                await run('pm2', ['save'], processOptions(path.join(previous, 'backend'), previousManifest.sha));
            }
            catch {
                fail('RELEASE_ROLLBACK_FAILED');
            }
        }
        throw error;
    }
    finally {
        if (pending && fs.existsSync(pending))
            removePending(root, pending);
        if (lockFd !== undefined) {
            fs.closeSync(lockFd);
            fs.unlinkSync(lock);
        }
    }
}
module.exports = { activateRelease, verifyApproval, extractArchive, switchPointer };
if (require.main === module) {
    const [root, archive, manifest, approval, sha, publicApiUrl, frontendOrigin] = process.argv.slice(2);
    if (process.platform !== 'linux' || process.env.ALLOW_LEGACY_DEPLOY !== '1' || !root || !archive || !manifest || !approval || !sha || !publicApiUrl || !frontendOrigin) {
        console.error('LEGACY_RELEASE_EXECUTION_NOT_APPROVED');
        process.exitCode = 1;
    }
    else
        activateRelease({ root, archive, manifest, approval, sha, publicApiUrl, frontendOrigin }).then(report => console.log(JSON.stringify(report))).catch(error => { console.error(error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'RELEASE_ACTIVATION_FAILED'); process.exitCode = 1; });
}
