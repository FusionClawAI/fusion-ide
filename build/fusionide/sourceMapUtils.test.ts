/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';
import { normalizeSourceMapRelativePath, stripSourceMappingURLContent } from './sourceMapUtils.ts';

suite('FusionIDE sourceMapUtils', () => {
	test('strips JS and CSS sourceMappingURL comments across LF and CRLF endings', () => {
		assert.strictEqual(
			stripSourceMappingURLContent('console.log(1);\n//# sourceMappingURL=https://main.vscode-cdn.net/sourcemaps/abc/core/a.js.map'),
			'console.log(1);'
		);
		assert.strictEqual(
			stripSourceMappingURLContent('console.log(1);\r\n//# sourceMappingURL=a.js.map\r\n'),
			'console.log(1);\r\n'
		);
		assert.strictEqual(
			stripSourceMappingURLContent('body{color:red}\n/*# sourceMappingURL=workbench.web.main.internal.css.map*/\n'),
			'body{color:red}\n'
		);
		assert.strictEqual(
			stripSourceMappingURLContent('body{color:red}\r\n/*# sourceMappingURL=https://main.vscode-cdn.net/sourcemaps/abc/a.css.map*/'),
			'body{color:red}'
		);
	});

	test('strips leading sourceMappingURL comments while preserving inline string literals', () => {
		assert.strictEqual(
			stripSourceMappingURLContent('//# sourceMappingURL=top.js.map\nexport const x = 1;\n'),
			'export const x = 1;\n'
		);
		const withLiteral = 'const marker = "//# sourceMappingURL=keep-me.js.map";\nconst css = "/*# sourceMappingURL=keep-me.css.map*/";\n';
		assert.strictEqual(stripSourceMappingURLContent(withLiteral), withLiteral);
	});

	test('normalizes Windows path separators to POSIX slashes for URLs', () => {
		assert.strictEqual(
			normalizeSourceMapRelativePath('vs\\workbench\\workbench.web.main.internal.js'),
			'vs/workbench/workbench.web.main.internal.js'
		);
		assert.strictEqual(
			normalizeSourceMapRelativePath('vs/code/browser/workbench/workbench.js'),
			'vs/code/browser/workbench/workbench.js'
		);
	});
});
