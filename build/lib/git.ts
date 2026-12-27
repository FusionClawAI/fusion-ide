/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import path from 'path';
import fs from 'fs';

// --- Start FusionIDE ---
function resolveGitDirs(repo: string): { gitDir: string; commonDir: string } | undefined {
	const dotGit = path.join(repo, '.git');
	let gitDir = dotGit;
	try {
		if (fs.statSync(dotGit).isFile()) {
			const pointer = fs.readFileSync(dotGit, 'utf8');
			const match = /^gitdir:\s*(.+)$/m.exec(pointer);
			if (!match) {
				return undefined;
			}
			gitDir = path.resolve(repo, match[1].trim());
		}
	} catch {
		return undefined;
	}

	let commonDir = gitDir;
	try {
		const rawCommonDir = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
		if (rawCommonDir) {
			commonDir = path.resolve(gitDir, rawCommonDir);
		}
	} catch {
		// Standard repositories do not have a commondir file.
	}

	return { gitDir, commonDir };
}

function readPackedRef(dir: string, ref: string): string | undefined {
	const packedRefsPath = path.join(dir, 'packed-refs');
	let refsRaw: string;
	try {
		refsRaw = fs.readFileSync(packedRefsPath, 'utf8').trim();
	} catch {
		return undefined;
	}

	const refsRegex = /^([0-9a-f]{40})\s+(.+)$/gm;
	let refsMatch: RegExpExecArray | null;
	const refs: { [ref: string]: string } = {};

	while (refsMatch = refsRegex.exec(refsRaw)) {
		refs[refsMatch[2].trim()] = refsMatch[1];
	}

	return refs[ref];
}
// --- End FusionIDE ---

/**
 * Returns the sha1 commit version of a repository or undefined in case of failure.
 */
export function getVersion(repo: string): string | undefined {
	// --- Start FusionIDE ---
	// Support both standard .git directories and linked git worktrees (where .git is
	// a gitfile pointing to the worktree metadata dir with a sibling commondir file).
	const dirs = resolveGitDirs(repo);
	if (!dirs) {
		return undefined;
	}
	const { gitDir, commonDir } = dirs;
	const headPath = path.join(gitDir, 'HEAD');
	// --- End FusionIDE ---
	let head: string;

	try {
		head = fs.readFileSync(headPath, 'utf8').trim();
	} catch (e) {
		return undefined;
	}

	if (/^[0-9a-f]{40}$/i.test(head)) {
		return head;
	}

	const refMatch = /^ref: (.*)$/.exec(head);

	if (!refMatch) {
		return undefined;
	}

	const ref = refMatch[1].trim();
	// --- Start FusionIDE ---
	const candidateDirs = commonDir === gitDir ? [gitDir] : [gitDir, commonDir];
	for (const dir of candidateDirs) {
		try {
			const value = fs.readFileSync(path.join(dir, ref), 'utf8').trim();
			if (/^[0-9a-f]{40}$/i.test(value)) {
				return value;
			}
		} catch {
			// noop
		}
	}

	for (const dir of commonDir === gitDir ? [gitDir] : [commonDir, gitDir]) {
		const packed = readPackedRef(dir, ref);
		if (packed) {
			return packed;
		}
	}

	return undefined;
	// --- End FusionIDE ---
}
