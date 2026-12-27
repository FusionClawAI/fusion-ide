/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Strip standalone JS line and CSS block `sourceMappingURL` comments from
 * bundled source text without disturbing string literals or unrelated lines.
 */
export function stripSourceMappingURLContent(contents: string): string {
	return contents
		.replace(/\r?\n[ \t]*\/\/# sourceMappingURL=[^\r\n]*/g, '')
		.replace(/^[ \t]*\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?/m, '')
		.replace(/\r?\n[ \t]*\/\*# sourceMappingURL=[^\r\n]*?\*\//g, '')
		.replace(/^[ \t]*\/\*# sourceMappingURL=[^\r\n]*?\*\/(?:\r?\n)?/m, '');
}

/**
 * Normalize a relative file path to POSIX forward slashes for URL construction
 * (e.g. `sourceMappingURL` on Windows).
 */
export function normalizeSourceMapRelativePath(relativePath: string): string {
	return relativePath.replaceAll('\\', '/');
}
