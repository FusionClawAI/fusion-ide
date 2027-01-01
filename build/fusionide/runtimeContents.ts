/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// REH-web uses the FusionClaw bridge. Only the separate upstream agent host
// needs these packages, including platform-specific optional dependencies.
const hostOnly = /(?:^|\/)node_modules\/(?:@(?:github|vscode)\/copilot(?:-[^/]+)?|@microsoft\/(?:1ds-[^/]+|mxc-sdk))(?:\/|$)/i;

export function belongsInWebRuntime(relative: string): boolean {
	return !hostOnly.test(relative.replaceAll('\\', '/'));
}
