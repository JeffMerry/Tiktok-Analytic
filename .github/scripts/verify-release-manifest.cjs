'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hex = (value, length) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
function fail(code) { throw new Error(code); }
function readMigrationManifest(directory) {
    return fs.readdirSync(directory).filter(name => name >= '20261213000000_' && name.endsWith('.sql')).sort().map(version => {
        if (!/^\d{14}_[a-zA-Z0-9_-]+\.sql$/.test(version))
            fail('INVALID_MIGRATION_NAME');
        const file = path.join(directory, version);
        if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink())
            fail('INVALID_MIGRATION_FILE');
        return { version, checksum: createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex') };
    });
}
function validateMigrationManifest(rows) {
    if (!Array.isArray(rows) || rows.length === 0 || rows.some((row, index) => !row || typeof row.version !== 'string' || !/^\d{14}_[a-zA-Z0-9_-]+\.sql$/.test(row.version) || !hex(row.checksum, 64) || index > 0 && rows[index - 1].version >= row.version))
        fail('INVALID_MIGRATION_MANIFEST');
}
function validateReleaseManifest(value) {
    if (!value || typeof value !== 'object' || !hex(value.sha, 40) || !hex(value.artifactSha256, 64))
        fail('INVALID_RELEASE_MANIFEST');
    validateMigrationManifest(value.migrations);
}
function verifyReleaseManifest(expected, observed) {
    validateReleaseManifest(expected);
    validateReleaseManifest(observed);
    if (expected.sha !== observed.sha)
        fail('RELEASE_SHA_MISMATCH');
    if (expected.artifactSha256 !== observed.artifactSha256)
        fail('RELEASE_DIGEST_MISMATCH');
    if (JSON.stringify(expected.migrations.map(({ version, checksum }) => ({ version, checksum }))) !== JSON.stringify(observed.migrations.map(({ version, checksum }) => ({ version, checksum }))))
        fail('RELEASE_MIGRATIONS_MISMATCH');
}
function hashFile(file) { if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink())
    fail('INVALID_RELEASE_FILE'); return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function releasePath(name) { return typeof name === 'string' && !name.includes('\\') && !path.posix.isAbsolute(name) && !name.split('/').some(part => !part || part === '.' || part === '..') && /^[a-zA-Z0-9_./-]+$/.test(name); }
function payloadFiles(root, installed = false) {
    const files = [];
    function walk(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name), relative = path.relative(root, file).split(path.sep).join('/');
            if (installed && (relative === 'backend/node_modules' || relative === 'release-manifest.json'))
                continue;
            if (!releasePath(relative) || fs.lstatSync(file).isSymbolicLink())
                fail('UNSAFE_RELEASE_PAYLOAD');
            if (entry.isDirectory())
                walk(file);
            else if (entry.isFile())
                files.push({ path: relative, sha256: hashFile(file) });
            else
                fail('UNSAFE_RELEASE_PAYLOAD');
        }
    }
    walk(root);
    return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
function validatePayloadManifest(manifest) {
    if (!Array.isArray(manifest.files) || !manifest.files.length)
        fail('INVALID_RELEASE_FILES');
    const required = ['backend/dist/app.js', 'backend/dist/productionPreflight.js', 'backend/package.json', 'backend/package-lock.json', 'backend/ecosystem.config.cjs', '.github/scripts/verify-release-manifest.cjs', '.github/scripts/activate-release.cjs'];
    const allowed = name => /^backend\/dist\/[a-zA-Z0-9_./-]+\.(?:js|json|map)$/.test(name) || /^backend\/supabase\/migrations\/\d{14}_[a-zA-Z0-9_-]+\.sql$/.test(name) || required.includes(name);
    const expected = manifest.files;
    if (expected.some((entry, index) => !releasePath(entry.path) || !allowed(entry.path) || !hex(entry.sha256, 64) || index > 0 && expected[index - 1].path.localeCompare(entry.path, 'en') >= 0))
        fail('INVALID_RELEASE_FILES');
    if (required.some(name => !expected.some(entry => entry.path === name)))
        fail('INCOMPLETE_RELEASE_FILES');
}
function verifyPayload(root, manifest, installed = false) {
    validatePayloadManifest(manifest);
    const expected = manifest.files, actual = payloadFiles(root, installed);
    if (JSON.stringify(expected) !== JSON.stringify(actual))
        fail('RELEASE_FILES_MISMATCH');
    const migrations = readMigrationManifest(path.join(root, 'backend/supabase/migrations'));
    verifyReleaseManifest(manifest, { ...manifest, migrations });
}
module.exports = { readMigrationManifest, validateMigrationManifest, validateReleaseManifest, validatePayloadManifest, verifyReleaseManifest, hashFile, releasePath, payloadFiles, verifyPayload };
if (require.main === module) {
    try {
        const [expectedFile, observedFile, archive] = process.argv.slice(2);
        if (!expectedFile || !observedFile || !archive || process.argv.length !== 5)
            fail('INVALID_RELEASE_ARGUMENTS');
        const expected = JSON.parse(fs.readFileSync(expectedFile, 'utf8')), observed = JSON.parse(fs.readFileSync(observedFile, 'utf8'));
        verifyReleaseManifest(expected, observed);
        if (hashFile(archive) !== observed.artifactSha256)
            fail('RELEASE_DIGEST_MISMATCH');
        console.log(JSON.stringify({ verified: true, sha: observed.sha }));
    }
    catch (error) {
        console.error(error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'RELEASE_VERIFICATION_FAILED');
        process.exitCode = 1;
    }
}
