/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	cachePaths,
	collectIdeInputFiles,
	computeInputKey,
	resolveCacheConfig,
	validateTarEntryList,
	verifyArchiveDigest,
} from './ci-cache.mjs';

describe('fusion-ide ci-cache/v1 seam (Condition 1)', () => {
	it('enforces trusted vs trial isolation', () => {
		const key = 'b'.repeat(64);
		const trusted = cachePaths({ trustLevel: 'trusted', branchSlug: 'fc/l27-ci-ide', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
		assert.deepEqual(trusted.readBases, [`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`]);
		assert.equal(trusted.writeBase, `ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`);

		const trial = cachePaths({ trustLevel: 'trial', branchSlug: 'fc/l27-ci-ide', kind: 'deps', repo: 'fusion-ide', osArch: 'linux-x64', key });
		assert.deepEqual(trial.readBases, [
			`ci-cache/v1/trial/fc-l27-ci-ide/deps/fusion-ide/linux-x64/${key}`,
			`ci-cache/v1/trusted/deps/fusion-ide/linux-x64/${key}`,
		]);
		assert.equal(trial.writeBase, `ci-cache/v1/trial/fc-l27-ci-ide/deps/fusion-ide/linux-x64/${key}`);
		assert.equal(resolveCacheConfig({}).trustLevel, 'trial');
	});

	it('discovers nested IDE lockfiles and hashes all inputs', async () => {
		const root = join(import.meta.dirname, '..', '..');
		const files = await collectIdeInputFiles(root);
		assert.ok(files.includes('package-lock.json'));
		assert.ok(files.includes('remote/package-lock.json'));
		assert.ok(files.includes('build/package-lock.json'));
		assert.ok(files.includes('.nvmrc'));
		assert.ok(files.length >= 40);
		const k1 = computeInputKey({ rootDir: root, repo: 'fusion-ide', kind: 'deps', osArch: 'linux-x64', inputFiles: ['.nvmrc'], toolVersions: ['node:v24.18.0'], imageDigest: 'sha256:1', buildFlags: 'ci' });
		const k2 = computeInputKey({ rootDir: root, repo: 'fusion-ide', kind: 'deps', osArch: 'linux-x64', inputFiles: ['.nvmrc'], toolVersions: ['node:v24.18.0'], imageDigest: 'sha256:2', buildFlags: 'ci' });
		assert.notEqual(k1, k2);
	});

	it('rejects tampered archives and tar path traversal', () => {
		const dir = mkdtempSync(join(tmpdir(), 'fc-ide-cache-test-'));
		try {
			const file = join(dir, 'deps.tar.zst');
			const data = Buffer.from('ide-cache-bytes');
			writeFileSync(file, data);
			const sha = createHash('sha256').update(data).digest('hex');
			assert.equal(verifyArchiveDigest(file, { schemaVersion: 1, sha256: sha, bytes: data.length }).ok, true);
			assert.equal(verifyArchiveDigest(file, { schemaVersion: 1, sha256: '0'.repeat(64), bytes: data.length }).ok, false);
			assert.equal(verifyArchiveDigest(file, { schemaVersion: 1, sha256: sha, bytes: data.length + 1 }).ok, false);
			assert.equal(validateTarEntryList('node_modules/a/b.js\nremote/node_modules/c.node\n').ok, true);
			assert.equal(validateTarEntryList('../escape.txt\n').ok, false);
			assert.equal(validateTarEntryList('/etc/passwd\n').ok, false);
			const src = readFileSync(new URL('./ci-cache.mjs', import.meta.url), 'utf8');
			assert.ok(src.includes("'--if-none-match', '*'"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
