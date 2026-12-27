/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, suite, test } from 'node:test';
import { getVersion } from '../git.ts';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';
const SHA_C = '3333333333333333333333333333333333333333';

const tempDirs: string[] = [];

function createTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-git-version-test-'));
	tempDirs.push(dir);
	return dir;
}

function writeFile(root: string, relativePath: string, content: string): void {
	const fullPath = path.join(root, relativePath);
	fs.mkdirSync(path.dirname(fullPath), { recursive: true });
	fs.writeFileSync(fullPath, content, 'utf8');
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

suite('build/lib/git getVersion', () => {
	test('reads loose ref, detached HEAD, and packed-refs from a standard .git directory', () => {
		const repo = createTempDir();
		writeFile(repo, '.git/HEAD', 'ref: refs/heads/main\n');
		writeFile(repo, '.git/refs/heads/main', `${SHA_A}\n`);
		assert.strictEqual(getVersion(repo), SHA_A);

		writeFile(repo, '.git/HEAD', `${SHA_B}\n`);
		assert.strictEqual(getVersion(repo), SHA_B);

		fs.rmSync(path.join(repo, '.git/refs/heads/main'));
		writeFile(repo, '.git/HEAD', 'ref: refs/heads/packed-branch\n');
		writeFile(repo, '.git/packed-refs', `# pack-refs with: peeled\n${SHA_C} refs/heads/packed-branch\n`);
		assert.strictEqual(getVersion(repo), SHA_C);
	});

	test('reads loose ref and packed-refs from a linked git worktree (.git file + commondir)', () => {
		const sandbox = createTempDir();
		const mainGit = path.join(sandbox, 'main-repo', '.git');
		const worktreeMeta = path.join(mainGit, 'worktrees', 'wt-b');
		const worktreeRoot = path.join(sandbox, 'worktree-b');

		writeFile(worktreeMeta, 'commondir', '../..\n');
		writeFile(worktreeMeta, 'HEAD', 'ref: refs/heads/feature-b\n');
		writeFile(mainGit, 'refs/heads/feature-b', `${SHA_A}\n`);
		writeFile(worktreeRoot, '.git', `gitdir: ${worktreeMeta}\n`);
		assert.strictEqual(getVersion(worktreeRoot), SHA_A);

		// Relative gitdir pointer + packed-refs in commondir
		const relativeGitDir = path.relative(worktreeRoot, worktreeMeta).replaceAll('\\', '/');
		writeFile(worktreeRoot, '.git', `gitdir: ${relativeGitDir}\n`);
		writeFile(worktreeMeta, 'HEAD', 'ref: refs/heads/packed-wt\n');
		writeFile(mainGit, 'packed-refs', `${SHA_B} refs/heads/packed-wt\n`);
		assert.strictEqual(getVersion(worktreeRoot), SHA_B);

		// Detached HEAD inside worktree
		writeFile(worktreeMeta, 'HEAD', `${SHA_C}\n`);
		assert.strictEqual(getVersion(worktreeRoot), SHA_C);
	});

	test('returns undefined for missing .git or unborn repository with no commits', () => {
		const emptyDir = createTempDir();
		assert.strictEqual(getVersion(emptyDir), undefined);

		writeFile(emptyDir, '.git/HEAD', 'ref: refs/heads/main\n');
		assert.strictEqual(getVersion(emptyDir), undefined);
	});

	test('resolves a 40-char commit SHA for the current repository or worktree root', () => {
		const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
		const resolved = getVersion(repoRoot);
		assert.match(resolved ?? '', /^[0-9a-f]{40}$/i);
	});
});
