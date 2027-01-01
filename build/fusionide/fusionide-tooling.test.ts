/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { suite, test } from 'node:test';
import { belongsInWebRuntime } from './runtimeContents.ts';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const require = createRequire(import.meta.url);

test('the web runtime leaves out upstream agent and telemetry dependencies', () => {
	for (const name of ['@github/copilot', '@github/copilot-sdk', '@github/copilot-win32-x64', '@vscode/copilot-api', '@microsoft/1ds-core-js', '@microsoft/1ds-post-js', '@microsoft/mxc-sdk']) {
		const entry = `node_modules/${name}/package.json`;
		assert.equal(belongsInWebRuntime(entry), false, name);
		assert.equal(belongsInWebRuntime(`extensions/nested/${entry}`.replaceAll('/', '\\')), false, name);
	}
	for (const entry of ['out/server-main.js', 'extensions/fusionide-bridge/package.json', 'node_modules/@vscode/ripgrep/bin/rg', 'node_modules/@github/other/index.js']) {
		assert.equal(belongsInWebRuntime(entry), true, entry);
	}
});

const fusionClawHeader = [
	'/*---------------------------------------------------------------------------------------------',
	' *  Copyright (c) FusionClaw. All rights reserved.',
	' *  Licensed under the MIT License. See License.txt in the project root for license information.',
	' *--------------------------------------------------------------------------------------------*/',
];

function readRepoFile(relativePath: string): string {
	return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function stripLineComments(source: string): string {
	return source
		.split(/\r?\n/)
		.filter(line => !/^\s*\/\//.test(line))
		.join('\n');
}

suite('FusionIDE tooling and hygiene invariants', () => {
	test('all build/fusionide source files carry FusionClaw header, use tabs, and JS files are allowlisted', () => {
		const allowlist = new Set(
			readRepoFile('.eslint-allowed-javascript-files')
				.split(/\r?\n/)
				.map(line => line.trim())
				.filter(line => line && !line.startsWith('#'))
		);
		const eslintConfig = readRepoFile('eslint.config.js');
		assert.ok(eslintConfig.includes("'build/fusionide/**/*.{js,cjs,mjs,ts,mts,cts}'"));

		const fusionideDir = path.join(repoRoot, 'build', 'fusionide');
		for (const entry of fs.readdirSync(fusionideDir)) {
			if (!/\.(js|cjs|mjs|ts|mts|cts)$/.test(entry)) {
				continue;
			}
			const relPath = `build/fusionide/${entry}`;
			if (/\.(js|cjs|mjs)$/.test(entry)) {
				assert.ok(allowlist.has(relPath), `${relPath} must be listed in .eslint-allowed-javascript-files`);
			}
			const content = readRepoFile(relPath);
			const lines = content.split(/\r?\n/);
			assert.deepStrictEqual(lines.slice(0, fusionClawHeader.length), fusionClawHeader, `${relPath} must start with FusionClaw header`);

			const badIndentLines: number[] = [];
			lines.forEach((line, index) => {
				if (!/^\s*$/.test(line) && !/^[\t]*[^\s]/.test(line) && !/^[\t]* \*/.test(line)) {
					badIndentLines.push(index + 1);
				}
			});
			assert.deepStrictEqual(badIndentLines, [], `${relPath} has space indentation on lines: ${badIndentLines.join(', ')}`);
		}
	});

	test('build/package.json test script is cross-platform and discovers build/fusionide tests', () => {
		const buildPkg = JSON.parse(readRepoFile('build/package.json')) as { scripts: Record<string, string> };
		const testScript = buildPkg.scripts.test;
		assert.ok(!testScript.includes("'"), `build/package.json test script must not use single quotes (breaks Windows cmd.exe): ${testScript}`);
		const globMatch = /"([^"]+)"/.exec(testScript);
		assert.ok(globMatch, `expected double-quoted glob in build/package.json test script: ${testScript}`);
		const matches = fs.globSync(globMatch[1], { cwd: path.join(repoRoot, 'build') })
			.map(file => file.replaceAll('\\', '/'));
		assert.ok(matches.includes('fusionide/apply-product-overlay.test.ts'));
		assert.ok(matches.includes('fusionide/sourceMapUtils.test.ts'));
		assert.ok(matches.includes('lib/test/git.test.ts'));
		assert.ok(matches.includes('lib/test/getVersion.test.ts'));
	});

	test('gulpfile.hygiene.ts avoids Windows-broken URL.pathname and hygiene checks gallery case-insensitively', () => {
		const hygieneGulpCode = stripLineComments(readRepoFile('build/gulpfile.hygiene.ts'));
		assert.ok(!hygieneGulpCode.includes('new URL(import.meta.url).pathname'));
		assert.ok(hygieneGulpCode.includes('import.meta.dirname'));

		const hygieneCode = readRepoFile('build/hygiene.ts');
		assert.ok(hygieneCode.includes('JSON.stringify(product.extensionsGallery ?? \'\').toLowerCase()'));
	});

	test('gulpfile.reh.ts and build/next/index.ts avoid vscode-cdn.net sourcemap leaks and stale letterpress assets', () => {
		const rehGulpCode = stripLineComments(readRepoFile('build/gulpfile.reh.ts'));
		assert.ok(!rehGulpCode.includes('vscode-cdn.net'));
		assert.ok(rehGulpCode.includes('srcSourceMapFilter'));

		const nextIndexCode = stripLineComments(readRepoFile('build/next/index.ts'));
		assert.ok(!nextIndexCode.includes('letterpress*.svg'));
		assert.ok(nextIndexCode.includes('fusionclaw-watermark-*.svg'));
		assert.ok(nextIndexCode.includes('normalizeSourceMapRelativePath'));
	});

	test('dev workflows exclude uninstalled extensions/copilot and disable it in code-server', () => {
		const rootPkg = JSON.parse(readRepoFile('package.json')) as { scripts: Record<string, string> };
		for (const scriptName of ['compile', 'watch', 'watch-transpile']) {
			assert.ok(!rootPkg.scripts[scriptName].includes('copilot'), `package.json scripts.${scriptName} must not run uninstalled copilot`);
		}

		const codeServer = require(path.join(repoRoot, 'scripts', 'code-server.js')) as {
			buildServerArgs: (argv: string[]) => string[];
			DISABLE_COPILOT_EXTENSION: string;
		};
		assert.deepStrictEqual(
			codeServer.buildServerArgs(['--port', '9888', '--launch']),
			[codeServer.DISABLE_COPILOT_EXTENSION, '--port', '9888']
		);
		assert.deepStrictEqual(
			codeServer.buildServerArgs(['--disable-extension=GitHub.copilot-chat', '--port', '9888']),
			['--disable-extension=GitHub.copilot-chat', '--port', '9888']
		);

		const codeServerBat = readRepoFile('scripts/code-server.bat');
		assert.ok(codeServerBat.includes('"%ROOT_DIR%\\scripts\\code-server.js"'));
		assert.ok(codeServerBat.includes('goto :failed'));

		const codeShCode = readRepoFile('scripts/code.sh')
			.split(/\r?\n/)
			.filter(line => !/^\s*#/.test(line))
			.join('\n');
		assert.ok(!codeShCode.includes('Code - OSS.exe'));
		assert.ok(codeShCode.includes('ELECTRON="$ROOT/.build/electron/$EXE_NAME.exe"'));

		const vscodeTestConfig = readRepoFile('.vscode-test.js');
		assert.ok(vscodeTestConfig.includes("fs.existsSync(path.join(__dirname, 'extensions', 'copilot', 'node_modules'))"));
	});

	test('tsgo waits for close event and macos-fusionide-pack.yml skips unused binary downloads', () => {
		const tsgoCode = stripLineComments(readRepoFile('build/lib/tsgo.ts'));
		assert.ok(tsgoCode.includes("child.on('close',"));
		assert.ok(!tsgoCode.includes("child.on('exit',"));

		const workflow = readRepoFile('.github/workflows/macos-fusionide-pack.yml');
		assert.ok(workflow.includes("ELECTRON_SKIP_BINARY_DOWNLOAD: '1'"));
		assert.ok(workflow.includes("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1'"));
		assert.ok(workflow.includes('ONNXRUNTIME_NODE_INSTALL: skip'));
	});

	test('all modified build and script modules pass Node 24 syntax check', () => {
		const files = [
			'build/fusionide/apply-product-overlay.mjs',
			'build/fusionide/generate-watermark.cjs',
			'build/fusionide/sourceMapUtils.ts',
			'build/gulpfile.hygiene.ts',
			'build/gulpfile.reh.ts',
			'build/hygiene.ts',
			'build/lib/git.ts',
			'build/lib/getVersion.ts',
			'build/lib/util.ts',
			'build/lib/tsgo.ts',
			'build/next/index.ts',
			'build/next/build-fast.ts',
			'build/next/test/build-fast.test.ts',
			'scripts/code-server.js',
			'.vscode-test.js',
			'eslint.config.js',
		];
		for (const relPath of files) {
			execFileSync(process.execPath, ['--check', path.join(repoRoot, relPath)], { stdio: 'pipe' });
		}
	});
});
