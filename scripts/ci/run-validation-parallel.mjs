/**
 * Parallel validation orchestrator for fusion-ide CI (ci/buildspec-validation.yml).
 *
 * Runs every validation gate with zero skipped checks:
 *   Wave 1 (concurrent from T=0):
 *     - product overlay check
 *     - transpile-client (~6s)
 *     - typecheck-client (~13s)
 *     - vscode-dts-compile-check + monaco-compile-check + test-build-scripts
 *     - Playwright Chromium readiness check (0s on full-linux-x64 builder image)
 *   Wave 2 (starts immediately when transpile-client completes, overlapping typecheck):
 *     - sharded Node unit tests (3 parallel workers -> all 15k+ tests)
 *     - sharded Chromium browser unit tests (5 parallel workers -> all 25k+ tests)
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');

function runCmd(cmd, args, extraEnv = {}) {
	return new Promise((resolveRun) => {
		const started = performance.now();
		const child = spawn(cmd, args, {
			cwd: ROOT,
			env: { ...process.env, ...extraEnv },
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
		child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
		child.on('error', (err) => {
			resolveRun({ exitCode: 1, elapsedSec: Number(((performance.now() - started) / 1000).toFixed(2)), output: err.message });
		});
		child.on('close', (code) => {
			resolveRun({
				exitCode: code ?? 1,
				elapsedSec: Number(((performance.now() - started) / 1000).toFixed(2)),
				output: [stdout.trim(), stderr.trim()].filter(Boolean).join('\n'),
			});
		});
	});
}

async function runTrack(name, fn) {
	const started = performance.now();
	try {
		const res = await fn();
		const elapsedSec = Number(((performance.now() - started) / 1000).toFixed(2));
		console.log(`[ide-ci] ${name}: ${res.ok ? 'PASS' : 'FAIL'} (${elapsedSec}s)`);
		return { name, ok: res.ok, elapsedSec, output: res.output };
	} catch (err) {
		const elapsedSec = Number(((performance.now() - started) / 1000).toFixed(2));
		const msg = err instanceof Error ? err.message : String(err);
		console.log(`[ide-ci] ${name}: FAIL (${elapsedSec}s)`);
		return { name, ok: false, elapsedSec, output: msg };
	}
}

async function runSequence(steps) {
	const logs = [];
	for (const step of steps) {
		const res = await runCmd(step.cmd[0], step.cmd.slice(1), step.env);
		if (res.output) logs.push(`[${step.label}]\n${res.output}`);
		if (res.exitCode !== 0) return { ok: false, output: logs.join('\n') };
	}
	return { ok: true, output: logs.join('\n') };
}

async function ensureChromiumReady() {
	// Check if Playwright's expected Chromium binary already exists (e.g. pre-baked /ms-playwright)
	const check = await runCmd('node', [
		'-e',
		"const fs=require('fs'), pw=require('playwright-core'); const p=pw.chromium.executablePath(); if(fs.existsSync(p)){console.log(p);process.exit(0);} process.exit(1);",
	]);
	if (check.exitCode === 0) {
		console.log(`[ide-ci] using pre-installed Chromium: ${check.output.trim()}`);
		return { ok: true, output: check.output };
	}
	// If /ms-playwright has a chromium installation from full-linux-x64 but a slightly different revision,
	// install only the Chromium binary without slow apt-get --with-deps when system libs are already present.
	const hasSystemLibs = existsSync('/ms-playwright') && readdirSync('/ms-playwright').some((d) => d.startsWith('chromium'));
	const installArgs = hasSystemLibs
		? ['exec', 'playwright', 'install', 'chromium']
		: ['exec', 'playwright', 'install', '--', '--with-deps', 'chromium'];
	const res = await runCmd('npm', installArgs);
	return { ok: res.exitCode === 0, output: res.output };
}

async function main() {
	const started = performance.now();
	const cpus = availableParallelism();
	const nodeShards = Number.parseInt(process.env.IDE_NODE_TEST_SHARDS || '', 10) || Math.max(2, Math.min(3, Math.floor(cpus / 3)));
	const browserShards = Number.parseInt(process.env.IDE_BROWSER_TEST_SHARDS || '', 10) || Math.max(2, Math.min(4, Math.floor(cpus / 2)));
	console.log(`[ide-ci] starting parallel validation (cpus=${cpus}, nodeShards=${nodeShards}, browserShards=${browserShards})`);

	// Start independent compile checks, Chromium check, and transpile concurrently at T=0
	const transpilePromise = runTrack('transpile-client', async () => {
		const res = await runCmd('npm', ['run', 'transpile-client']);
		return { ok: res.exitCode === 0, output: res.output };
	});
	const chromiumPromise = runTrack('chromium-ready', () => ensureChromiumReady());
	const staticTracks = [
		runTrack('overlay+dts+monaco+build-tests', () =>
			runSequence([
				{ label: 'overlay-check', cmd: ['node', 'build/fusionide/apply-product-overlay.mjs', '--check'] },
				{ label: 'vscode-dts-compile-check', cmd: ['npm', 'run', 'vscode-dts-compile-check'] },
				{ label: 'monaco-compile-check', cmd: ['npm', 'run', 'monaco-compile-check'] },
				{ label: 'test-build-scripts', cmd: ['npm', 'run', 'test-build-scripts'] },
			]),
		),
		runTrack('typecheck-client', async () => {
			const res = await runCmd('npm', ['run', 'typecheck-client']);
			return { ok: res.exitCode === 0, output: res.output };
		}),
	];

	const transpileResult = await transpilePromise;
	if (!transpileResult.ok) {
		console.error(`--- transpile-client ---\n${transpileResult.output}`);
		process.exit(1);
	}

	// Immediately launch sharded Node tests once out/ is transpiled
	const nodeTestTracks = [];
	for (let i = 1; i <= nodeShards; i++) {
		nodeTestTracks.push(
			runTrack(`test-node-${i}/${nodeShards}`, async () => {
				const res = await runCmd(
					'npx',
					['mocha', 'test/unit/node/index.js', '--delay', '--ui=tdd', '--timeout=15000', '--exit'],
					{ FUSIONIDE_TEST_SHARD: `${i}/${nodeShards}` },
				);
				return { ok: res.exitCode === 0, output: res.output };
			}),
		);
	}

	// Wait for Chromium readiness (0s if pre-installed) then launch sharded browser tests
	const chromiumResult = await chromiumPromise;
	const browserTestTracks = [];
	if (chromiumResult.ok) {
		const useXvfb = process.platform === 'linux' && existsSync('/usr/bin/xvfb-run');
		for (let i = 1; i <= browserShards; i++) {
			browserTestTracks.push(
				runTrack(`test-browser-${i}/${browserShards}`, async () => {
					const cmd = useXvfb ? 'xvfb-run' : 'node';
					const args = useXvfb
						? ['-a', 'node', 'test/unit/browser/index.js', '--browser', 'chromium', '--reporter', 'dot']
						: ['test/unit/browser/index.js', '--browser', 'chromium', '--reporter', 'dot'];
					const res = await runCmd(cmd, args, { FUSIONIDE_TEST_SHARD: `${i}/${browserShards}` });
					return { ok: res.exitCode === 0, output: res.output };
				}),
			);
		}
	}

	const allResults = [
		transpileResult,
		chromiumResult,
		...(await Promise.all([...staticTracks, ...nodeTestTracks, ...browserTestTracks])),
	];

	const failed = allResults.filter((r) => !r.ok);
	for (const r of allResults) {
		if (!r.ok) {
			const clean = r.output.replace(/_devCssData=[^&\s]+/g, '_devCssData=<redacted>');
			console.error(`\n=== FAILED: ${r.name} ===\n${clean.slice(-6000)}`);
		} else if (r.name.startsWith('test-node-') || r.name.startsWith('test-browser-')) {
			const tail = r.output.split('\n').filter((l) => /passing|failing|pending/i.test(l)).slice(-3).join(' | ');
			if (tail) console.log(`[ide-ci] ${r.name}: ${tail}`);
		}
	}

	const wallSec = ((performance.now() - started) / 1000).toFixed(2);
	console.log(`[ide-ci] finished ${allResults.length} tracks in ${wallSec}s (${failed.length} failed)`);
	if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
	console.error(`[ide-ci] ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
});
