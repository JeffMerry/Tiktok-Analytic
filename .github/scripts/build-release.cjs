'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const tools = require('./verify-release-manifest.cjs');
function buildRelease(root, destination, sha, options = {}) {
    if (!/^[a-f0-9]{40}$/.test(sha))
        throw Error('INVALID_RELEASE_SHA');
    if (options.verifyGit !== false) {
        if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== sha)
            throw Error('SOURCE_SHA_MISMATCH');
        if (execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', 'backend/src', 'backend/supabase/migrations', 'backend/package.json', 'backend/package-lock.json', 'backend/ecosystem.config.cjs', '.github/scripts'], { cwd: root, encoding: 'utf8' }).trim())
            throw Error('RELEASE_SOURCE_NOT_CLEAN');
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-release-'));
    try {
        const entries = ['backend/dist', 'backend/package.json', 'backend/package-lock.json', 'backend/ecosystem.config.cjs', 'backend/supabase/migrations', '.github/scripts/verify-release-manifest.cjs', '.github/scripts/activate-release.cjs'];
        for (const entry of entries) {
            const source = path.join(root, entry);
            if (fs.lstatSync(source).isSymbolicLink())
                throw Error('UNSAFE_RELEASE_SOURCE');
            fs.mkdirSync(path.dirname(path.join(stage, entry)), { recursive: true });
            fs.cpSync(source, path.join(stage, entry), { recursive: true, dereference: false });
        }
        const files = tools.payloadFiles(stage), migrations = tools.readMigrationManifest(path.join(stage, 'backend/supabase/migrations'));
        const report = { schemaVersion: 1, mode: 'legacy', sha, artifactSha256: '0'.repeat(64), migrations, files };
        tools.verifyPayload(stage, report);
        fs.mkdirSync(destination, { recursive: true });
        const archive = path.join(destination, `${sha}.tar.gz`), manifest = path.join(destination, `${sha}.json`);
        if (fs.existsSync(archive) || fs.existsSync(manifest))
            throw Error('RELEASE_ARTIFACT_ALREADY_EXISTS');
        execFileSync('tar', ['-czf', archive, '-C', stage, ...entries], { stdio: 'pipe' });
        report.artifactSha256 = tools.hashFile(archive);
        fs.writeFileSync(manifest, JSON.stringify(report, null, 2), { flag: 'wx' });
        return { archive, manifest, sha, artifactSha256: report.artifactSha256 };
    }
    finally {
        if (fs.realpathSync(path.dirname(stage)) !== fs.realpathSync(os.tmpdir()) || !path.basename(stage).startsWith('tiktok-release-') || fs.lstatSync(stage).isSymbolicLink())
            throw Error('UNSAFE_RELEASE_CLEANUP');
        fs.rmSync(stage, { recursive: true, force: true });
    }
}
module.exports = { buildRelease };
if (require.main === module) {
    try {
        const [destination, sha] = process.argv.slice(2);
        if (!destination || !sha)
            throw Error('INVALID_BUILD_ARGUMENTS');
        console.log(JSON.stringify(buildRelease(path.resolve(__dirname, '../..'), path.resolve(destination), sha)));
    }
    catch (error) {
        console.error(error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'RELEASE_BUILD_FAILED');
        process.exitCode = 1;
    }
}
