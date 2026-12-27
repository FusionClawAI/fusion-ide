import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { cachePaths, resolveCacheConfig, sha256File, validateTarEntryList, verifyAndUnpackArchive, verifyArchiveDigest } from './ci-cache.mjs';

test('cache defaults OFF when CI_CACHE_BUCKET or CI_CACHE_TRUST_LEVEL is unset', () => {
	assert.equal(resolveCacheConfig({}).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_TRUST_LEVEL: 'trial' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'unknown' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trusted', CI_CACHE_DISABLE: '1' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trusted' }).disabled, false);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'main' }).disabled, false);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trial' }).disabled, false);
});

test('3-tier isolation: trusted reads trusted only; main writes main only; trial writes trial only', () => {
	const key = '0123456789abcdef0123456789abcdef';
	const trusted = cachePaths({ trustLevel: 'trusted', branchSlug: 'main', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
	assert.deepEqual(trusted.readBases, [`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`]);
	assert.equal(trusted.writeBase, `ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`);
	assert.ok(!trusted.readBases.some((p) => p.includes('/trial/') || p.includes('/main/')));

	const main = cachePaths({ trustLevel: 'main', branchSlug: 'main', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
	assert.equal(main.writeBase, `ci-cache/v1/main/deps/fusion-ide/linux-x64/${key}`);
	assert.deepEqual(main.readBases, [
		`ci-cache/v1/main/deps/fusion-ide/linux-x64/${key}`,
		`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`,
	]);
	assert.ok(!main.readBases.some((p) => p.includes('/trial/')));

	const trial = cachePaths({ trustLevel: 'trial', branchSlug: 'pr-99', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
	assert.equal(trial.writeBase, `ci-cache/v1/trial/pr-99/deps/fusion-ide/linux-x64/${key}`);
	assert.deepEqual(trial.readBases, [
		`ci-cache/v1/trial/pr-99/deps/fusion-ide/linux-x64/${key}`,
		`ci-cache/v1/main/deps/fusion-ide/linux-x64/${key}`,
		`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`,
	]);
});

test('rejects unsafe tar entries, foreign files outside allowed prefixes, links, and digest mismatches', () => {
	assert.equal(validateTarEntryList('node_modules/a\n../escape\n').ok, false);
	assert.equal(validateTarEntryList('/etc/passwd\n').ok, false);
	assert.equal(validateTarEntryList('C:\\Windows\\evil.dll\n').ok, false);
	assert.equal(validateTarEntryList('node_modules/a/index.js\n', { allowedPrefixes: ['node_modules'] }).ok, true);
	assert.equal(validateTarEntryList('-rw-r--r-- 0 u g 5 Dec 27 12:00 src/evil.ts\n', { allowedPrefixes: ['node_modules'] }).ok, false);
	assert.equal(validateTarEntryList('lrwxrwxrwx 0 u g 0 Dec 27 12:00 node_modules/x -> /etc/passwd\n', { allowedPrefixes: ['node_modules'], allowRelativeSymlinks: true }).ok, false);
	assert.equal(validateTarEntryList('hrw-r--r-- 0 u g 0 Dec 27 12:00 node_modules/x link to src/a.ts\n', { allowedPrefixes: ['node_modules'], allowRelativeSymlinks: true }).ok, false);

	const dir = mkdtempSync(join(tmpdir(), 'ide-cache-test-'));
	try {
		const f = join(dir, 'a.tar');
		writeFileSync(f, 'payload');
		const sha = sha256File(f);
		assert.equal(verifyArchiveDigest(f, { schemaVersion: 1, sha256: sha, bytes: 7 }).ok, true);
		assert.equal(verifyArchiveDigest(f, { schemaVersion: 1, sha256: '0'.repeat(64), bytes: 7 }).ok, false);

		// Real tar.gz containing a foreign file outside node_modules must be rejected before unpack
		const srcTree = join(dir, 'src');
		const unpackTree = join(dir, 'out');
		mkdirSync(join(srcTree, 'node_modules', 'pkg'), { recursive: true });
		mkdirSync(join(srcTree, 'build'), { recursive: true });
		mkdirSync(unpackTree, { recursive: true });
		writeFileSync(join(srcTree, 'node_modules', 'pkg', 'index.js'), 'ok');
		writeFileSync(join(srcTree, 'build', 'evil.js'), 'bad');
		const tarFile = join(dir, 'bad.tar.gz');
		assert.equal(spawnSync('tar', ['-czf', tarFile, 'node_modules/pkg/index.js', 'build/evil.js'], { cwd: srcTree }).status, 0);
		assert.throws(() => verifyAndUnpackArchive(unpackTree, tarFile, 'gz', ['node_modules']), /outside allowed prefixes/i);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('Windows builder caches only official pinned zips and macOS pack workflow caches no node_modules', () => {
	const winScript = readFileSync(new URL('./build-ide-windows-server.ps1', import.meta.url), 'utf8');
	assert.ok(!winScript.includes('tools.tar'));
	assert.ok(winScript.includes('Get-PinnedOfficialZip'));
	const macWf = readFileSync(new URL('../../.github/workflows/macos-fusionide-pack.yml', import.meta.url), 'utf8');
	assert.ok(!macWf.includes('actions/cache'));
});
