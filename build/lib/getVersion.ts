/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as git from './git.ts';

export function getVersion(root: string): string | undefined {
	// --- Start FusionIDE ---
	// Local archive builds carry the resolved commit without its Git history.
	for (const envVar of ['BUILD_SOURCEVERSION', 'SOURCE_COMMIT']) {
		const value = process.env[envVar]?.trim();
		if (value && /^[0-9a-f]{40}$/i.test(value)) {
			return value;
		}
	}

	return git.getVersion(root);
	// --- End FusionIDE ---
}
