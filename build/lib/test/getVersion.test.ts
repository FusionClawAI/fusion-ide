/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, suite, test } from 'node:test';
import { getVersion } from '../getVersion.ts';

const SHA_AZURE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_SOURCE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_CODEBUILD = 'cccccccccccccccccccccccccccccccccccccccc';
const SHA_GIT = 'dddddddddddddddddddddddddddddddddddddddd';

const envKeys = ['BUILD_SOURCEVERSION', 'SOURCE_COMMIT', 'CODEBUILD_RESOLVED_SOURCE_VERSION'] as const;
const savedEnv: Partial<Record<typeof envKeys[number], string | undefined>> = {};
const tempDirs: string[] = [];

function saveAndClearEnv(): void {
	for (const key of envKeys) {
		if (!Object.hasOwn(savedEnv, key)) {
			savedEnv[key] = process.env[key];
		}
		delete process.env[key];
	}
}

function createUnbornRepo(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-getversion-test-'));
	tempDirs.push(dir);
	fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
	fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
	return dir;
}

afterEach(() => {
	for (const key of envKeys) {
		if (Object.hasOwn(savedEnv, key)) {
			const original = savedEnv[key];
			if (original === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = original;
			}
			delete savedEnv[key];
		}
	}
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

suite('build/lib/getVersion', () => {
	test('prefers BUILD_SOURCEVERSION, then SOURCE_COMMIT, then CODEBUILD_RESOLVED_SOURCE_VERSION, trimming whitespace', () => {
		const repo = createUnbornRepo();
		saveAndClearEnv();

		process.env.CODEBUILD_RESOLVED_SOURCE_VERSION = ` ${SHA_CODEBUILD}\n`;
		assert.strictEqual(getVersion(repo), SHA_CODEBUILD);

		process.env.SOURCE_COMMIT = `  ${SHA_SOURCE} `;
		assert.strictEqual(getVersion(repo), SHA_SOURCE);

		process.env.BUILD_SOURCEVERSION = `${SHA_AZURE}\n`;
		assert.strictEqual(getVersion(repo), SHA_AZURE);
	});

	test('ignores non-SHA environment values and falls back to git metadata', () => {
		const repo = createUnbornRepo();
		fs.mkdirSync(path.join(repo, '.git', 'refs', 'heads'), { recursive: true });
		fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main'), `${SHA_GIT}\n`, 'utf8');

		saveAndClearEnv();
		process.env.BUILD_SOURCEVERSION = 'not-a-sha';
		process.env.SOURCE_COMMIT = '12345';
		process.env.CODEBUILD_RESOLVED_SOURCE_VERSION = '';
		assert.strictEqual(getVersion(repo), SHA_GIT);
	});
});
