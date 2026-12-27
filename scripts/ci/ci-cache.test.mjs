import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { cachePaths, resolveCacheConfig, sha256File, validateTarEntryList, verifyArchiveDigest } from './ci-cache.mjs';

test('cache defaults OFF when CI_CACHE_BUCKET or CI_CACHE_TRUST_LEVEL is unset', () => {
	assert.equal(resolveCacheConfig({}).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_TRUST_LEVEL: 'trial' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'unknown' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trusted', CI_CACHE_DISABLE: '1' }).disabled, true);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trusted' }).disabled, false);
	assert.equal(resolveCacheConfig({ CI_CACHE_BUCKET: 'b', CI_CACHE_TRUST_LEVEL: 'trial' }).disabled, false);
});

test('trusted builds read and write trusted tier only; trial writes trial tier only', () => {
	const key = '0123456789abcdef0123456789abcdef';
	const trusted = cachePaths({ trustLevel: 'trusted', branchSlug: 'main', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
	assert.deepEqual(trusted.readBases, [`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`]);
	assert.equal(trusted.writeBase, `ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`);
	assert.ok(!trusted.readBases.some((p) => p.includes('/trial/')));

	const trial = cachePaths({ trustLevel: 'trial', branchSlug: 'pr-99', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
	assert.equal(trial.writeBase, `ci-cache/v1/trial/pr-99/deps/fusion-ide/linux-x64/${key}`);
	assert.deepEqual(trial.readBases, [
		`ci-cache/v1/trial/pr-99/deps/fusion-ide/linux-x64/${key}`,
		`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`,
	]);
});

test('rejects unsafe tar entries and digest mismatches', () => {
	assert.equal(validateTarEntryList('node_modules/a\n../escape\n').ok, false);
	assert.equal(validateTarEntryList('/etc/passwd\n').ok, false);
	assert.equal(validateTarEntryList('C:\\Windows\\evil.dll\n').ok, false);
	assert.equal(validateTarEntryList('node_modules/a/index.js\n').ok, true);

	const dir = mkdtempSync(join(tmpdir(), 'ide-cache-test-'));
	try {
		const f = join(dir, 'a.tar');
		writeFileSync(f, 'payload');
		const sha = sha256File(f);
		assert.equal(verifyArchiveDigest(f, { schemaVersion: 1, sha256: sha, bytes: 7 }).ok, true);
		assert.equal(verifyArchiveDigest(f, { schemaVersion: 1, sha256: '0'.repeat(64), bytes: 7 }).ok, false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
