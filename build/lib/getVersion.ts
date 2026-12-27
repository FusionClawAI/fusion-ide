/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as git from './git.ts';

export function getVersion(root: string): string | undefined {
	// --- Start FusionIDE ---
	// Azure Pipelines provides BUILD_SOURCEVERSION; AWS CodeBuild / FusionIDE release
	// pipelines provide SOURCE_COMMIT or CODEBUILD_RESOLVED_SOURCE_VERSION when
	// CodePipeline delivers CODE_ZIP without Git history.
	for (const envVar of ['BUILD_SOURCEVERSION', 'SOURCE_COMMIT', 'CODEBUILD_RESOLVED_SOURCE_VERSION']) {
		const value = process.env[envVar]?.trim();
		if (value && /^[0-9a-f]{40}$/i.test(value)) {
			return value;
		}
	}

	return git.getVersion(root);
	// --- End FusionIDE ---
}
