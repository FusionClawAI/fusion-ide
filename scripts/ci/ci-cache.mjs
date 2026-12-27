/**
 * Shared CI cache seam for fusion-ide aligned with calm-panda's fc-ci-cache.mjs
 * and Condition 1 / Condition 2 trust isolation and integrity rules.
 *
 * Supports caching all nested node_modules directories declared in build/npm/dirs.ts
 * keyed by SHA-256 of every package.json, package-lock.json, .npmrc, .nvmrc,
 * build/npm/postinstall.ts, Node version, builder image digest, and build flags.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
	closeSync,
	existsSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CACHE_BUCKET = 'serverless-fusionclaw-artifacts';
export const DEFAULT_CACHE_REGION = 'us-east-1';
export const CACHE_PREFIX_ROOT = 'ci-cache/v1';
export const VALID_KINDS = new Set(['sccache', 'deps', 'native', 'gradle', 'proofs', 'tools']);

export function sanitizeSlug(raw) {
	const cleaned = String(raw || 'branch')
		.replace(/^refs\/(heads|tags|pull)\//, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40);
	return cleaned || 'branch';
}

export function resolveCacheConfig(env = process.env) {
	const bucket = (env.CI_CACHE_BUCKET || env.FC_CI_CACHE_BUCKET || '').trim();
	const region = env.CI_CACHE_REGION || DEFAULT_CACHE_REGION;
	const rawTrust = (env.CI_CACHE_TRUST_LEVEL || '').trim();
	const trustLevel = rawTrust === 'trusted' ? 'trusted' : rawTrust === 'main' ? 'main' : rawTrust === 'trial' ? 'trial' : '';
	const branchSlug = sanitizeSlug(
		env.CI_CACHE_BRANCH_SLUG || env.FC_CI_BRANCH || env.SOURCE_BRANCH || env.GITHUB_REF_NAME || 'branch',
	);
	const disabled = env.CI_CACHE_DISABLE === '1' || !bucket || !trustLevel;
	return { bucket, region, trustLevel: trustLevel || 'trial', branchSlug, disabled };
}

export function cachePaths({ trustLevel, branchSlug, kind, repo, osArch, key, ext = 'tar.zst' }) {
	if (!VALID_KINDS.has(kind)) throw new Error(`Unsupported cache kind: ${kind}`);
	if (!/^[a-z0-9._-]+$/i.test(repo)) throw new Error(`Invalid cache repo: ${repo}`);
	if (!/^[a-z0-9._-]+$/i.test(osArch)) throw new Error(`Invalid cache os-arch: ${osArch}`);
	if (!/^[a-f0-9]{16,64}$/i.test(key)) throw new Error(`Invalid cache key: ${key}`);
	const trustedBase = `${CACHE_PREFIX_ROOT}/trusted/${kind}/${repo}/${osArch}/${key}`;
	const mainBase = `${CACHE_PREFIX_ROOT}/main/${kind}/${repo}/${osArch}/${key}`;
	const trialBase = `${CACHE_PREFIX_ROOT}/trial/${sanitizeSlug(branchSlug)}/${kind}/${repo}/${osArch}/${key}`;
	if (trustLevel === 'trusted') {
		return { readBases: [trustedBase], writeBase: trustedBase, ext };
	}
	if (trustLevel === 'main') {
		return { readBases: [mainBase, trustedBase], writeBase: mainBase, ext };
	}
	return { readBases: [trialBase, mainBase, trustedBase], writeBase: trialBase, ext };
}

export function sha256File(filePath) {
	const hash = createHash('sha256');
	const fd = openSync(filePath, 'r');
	const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
	try {
		while (true) {
			const n = readSync(fd, buf, 0, buf.length, null);
			if (n <= 0) break;
			hash.update(n === buf.length ? buf : buf.subarray(0, n));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

function equalSha256(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string' || !/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) {
		return false;
	}
	return timingSafeEqual(Buffer.from(a.toLowerCase(), 'hex'), Buffer.from(b.toLowerCase(), 'hex'));
}

function parseVerboseTarLine(line) {
	const m = line.match(/^([\-dlhcbpsDL])[\-rwxstST]{9}[+@.]?\s+/);
	if (!m) return { verbose: false, mode: null, path: line };
	const mode = m[1];
	const gnu = line.match(/^[\-dlhcbpsDL][\-rwxstST]{9}[+@.]?\s+\S+\s+\S+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.+)$/);
	if (gnu) return { verbose: true, mode, path: gnu[1] };
	const bsd = line.match(/^[\-dlhcbpsDL][\-rwxstST]{9}[+@.]?\s+\d+\s+\S+\s+\S+\s+\d+\s+[A-Z][a-z]{2}\s+\d+\s+(?:\d{2}:\d{2}|\d{4})\s+(.+)$/);
	if (bsd) return { verbose: true, mode, path: bsd[1] };
	return { verbose: true, mode, path: line.split(/\s+/).slice(5).join(' ') };
}

export function validateTarEntryList(listing, options = {}) {
	const allowedPrefixes = (options.allowedPrefixes || [])
		.map((p) => String(p || '').replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, ''))
		.filter(Boolean);
	const allowSymlinksInsidePrefix = Boolean(options.allowRelativeSymlinks);
	for (const raw of String(listing || '').split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const parsed = parseVerboseTarLine(line);
		let entry = parsed.path;
		if (parsed.verbose) {
			const isLink = parsed.mode === 'l' || parsed.mode === 'h';
			if (parsed.mode !== '-' && parsed.mode !== 'd' && !(allowSymlinksInsidePrefix && parsed.mode === 'l')) {
				return { ok: false, unsafeEntry: line, reason: `disallowed tar entry type (${parsed.mode})` };
			}
			if (isLink) {
				const arrow = entry.indexOf(' -> ');
				if (!allowSymlinksInsidePrefix || parsed.mode !== 'l' || arrow === -1) {
					return { ok: false, unsafeEntry: line, reason: 'disallowed link entry' };
				}
				const target = entry.slice(arrow + 4).trim().replaceAll('\\', '/');
				if (target.startsWith('/') || /^[A-Za-z]:/.test(target) || target.split('/').filter((s) => s === '..').length > 4) {
					return { ok: false, unsafeEntry: line, reason: 'unsafe symlink target' };
				}
				entry = entry.slice(0, arrow).trim();
			} else if (entry.includes(' -> ') || entry.includes(' link to ')) {
				return { ok: false, unsafeEntry: line, reason: 'disallowed link entry' };
			}
		}
		const norm = entry.replaceAll('\\', '/');
		if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
			return { ok: false, unsafeEntry: entry, reason: 'path traversal or absolute path' };
		}
		if (allowedPrefixes.length > 0) {
			const stripped = norm.replace(/^\.\//, '').replace(/\/+$/, '');
			const allowed = allowedPrefixes.some((prefix) => stripped === prefix || stripped.startsWith(`${prefix}/`));
			if (!allowed) {
				return { ok: false, unsafeEntry: entry, reason: `outside allowed prefixes` };
			}
		}
	}
	return { ok: true };
}

export function verifyArchiveDigest(archivePath, meta) {
	if (!meta || typeof meta !== 'object') return { ok: false, reason: 'missing metadata' };
	const expectedSha = typeof meta.sha256 === 'string' ? meta.sha256 : meta.contentSha256;
	const expectedBytes = typeof meta.bytes === 'number' ? meta.bytes : meta.contentBytes;
	if (meta.schemaVersion !== 1 || typeof expectedSha !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha)) {
		return { ok: false, reason: 'malformed metadata' };
	}
	if (!existsSync(archivePath)) return { ok: false, reason: 'missing archive' };
	const actualBytes = statSync(archivePath).size;
	if (typeof expectedBytes === 'number' && actualBytes !== expectedBytes) {
		return { ok: false, reason: `size mismatch (expected ${expectedBytes}, got ${actualBytes})` };
	}
	const actualSha = sha256File(archivePath);
	if (!equalSha256(actualSha, expectedSha)) {
		return { ok: false, reason: `sha256 mismatch (expected ${expectedSha}, got ${actualSha})` };
	}
	return { ok: true, sha256: actualSha, bytes: actualBytes };
}

async function discoverIdeDirs(rootDir) {
	const dirsModPath = resolve(rootDir, 'build', 'npm', 'dirs.ts');
	if (existsSync(dirsModPath)) {
		const mod = await import(`file://${dirsModPath.replaceAll('\\', '/')}`);
		if (Array.isArray(mod.dirs)) return mod.dirs;
	}
	return ['', 'build', 'remote', 'remote/web'];
}

export async function collectIdeInputFiles(rootDir) {
	const dirs = await discoverIdeDirs(rootDir);
	const files = [];
	for (const dir of dirs) {
		const base = dir === '' ? rootDir : join(rootDir, dir);
		for (const file of ['package.json', 'package-lock.json', '.npmrc']) {
			const full = join(base, file);
			if (existsSync(full) && statSync(full).isFile()) {
				files.push(relative(rootDir, full).replaceAll('\\', '/'));
			}
		}
	}
	for (const extra of ['.nvmrc', 'build/npm/dirs.ts', 'build/npm/postinstall.ts', 'build/npm/preinstall.ts', 'build/checksums/electron.txt']) {
		if (existsSync(join(rootDir, extra))) files.push(extra);
	}
	return [...new Set(files)].sort();
}

export async function collectIdeNodeModulesPaths(rootDir) {
	const dirs = await discoverIdeDirs(rootDir);
	const paths = [];
	for (const dir of dirs) {
		const rel = dir === '' ? 'node_modules' : `${dir}/node_modules`;
		if (existsSync(join(rootDir, rel))) paths.push(rel);
	}
	for (const extra of ['.build/typings']) {
		if (existsSync(join(rootDir, extra))) paths.push(extra);
	}
	return paths;
}

export function computeInputKey({
	rootDir = process.cwd(),
	repo,
	kind,
	osArch,
	inputFiles = [],
	toolVersions = [],
	imageDigest = '',
	buildFlags = '',
}) {
	const hash = createHash('sha256');
	hash.update(`schema=ci-cache-v1\nrepo=${repo}\nkind=${kind}\nosArch=${osArch}\n`);
	hash.update(`imageDigest=${imageDigest}\nbuildFlags=${buildFlags}\n`);
	for (const tv of [...toolVersions].sort()) {
		hash.update(`tool=${tv}\n`);
	}
	for (const rel of [...inputFiles].sort()) {
		const full = resolve(rootDir, rel);
		hash.update(`file=${rel.replaceAll('\\', '/')}\n`);
		if (existsSync(full) && statSync(full).isFile()) {
			hash.update(readFileSync(full));
		} else {
			hash.update('<missing>');
		}
		hash.update('\n');
	}
	return hash.digest('hex');
}

function hasZstd() {
	return spawnSync('zstd', ['--version'], { stdio: 'ignore' }).status === 0;
}

function aws(args, region) {
	return spawnSync('aws', [...args, '--region', region, '--no-cli-pager'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
}

function packArchive(rootDir, paths, archivePath, format) {
	const existing = paths.filter((p) => existsSync(resolve(rootDir, p)));
	if (existing.length === 0) return false;
	const t0 = Date.now();
	if (format === 'zst') {
		if (process.platform !== 'win32') {
			const res = spawnSync('tar', ['--use-compress-program=zstd -T0 -3', '-cf', archivePath, ...existing], {
				cwd: rootDir,
				encoding: 'utf8',
			});
			if (res.status === 0) {
				console.log(`[ci-cache] packed ${existing.length} dirs in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
				return true;
			}
		}
		const tarPath = `${archivePath}.tar`;
		const t = spawnSync('tar', ['-cf', tarPath, ...existing], { cwd: rootDir, encoding: 'utf8' });
		if (t.status !== 0) throw new Error(`tar pack failed: ${t.stderr}`);
		const t1 = Date.now();
		const z = spawnSync('zstd', ['-T0', '-1', '-q', '-f', tarPath, '-o', archivePath], { encoding: 'utf8' });
		rmSync(tarPath, { force: true });
		if (z.status !== 0) throw new Error(`zstd compress failed: ${z.stderr}`);
		console.log(`[ci-cache] packed ${existing.length} dirs (tar=${((t1 - t0) / 1000).toFixed(1)}s, zstd=${((Date.now() - t1) / 1000).toFixed(1)}s)`);
		return true;
	}
	const tarArgs = format === 'tar' ? ['-cf', archivePath, ...existing] : ['-czf', archivePath, ...existing];
	const res = spawnSync('tar', tarArgs, { cwd: rootDir, encoding: 'utf8' });
	if (res.status !== 0) throw new Error(`tar pack failed: ${res.stderr}`);
	console.log(`[ci-cache] packed ${existing.length} dirs (${format}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
	return true;
}

export async function allowedIdeCachePrefixes(rootDir) {
	const dirs = await discoverIdeDirs(rootDir);
	const prefixes = dirs.map((d) => (d === '' ? 'node_modules' : `${d}/node_modules`));
	prefixes.push('.build/typings');
	return [...new Set(prefixes)];
}

export function verifyAndUnpackArchive(rootDir, archivePath, format, allowedPrefixes = []) {
	// node_modules/.bin uses relative symlinks (e.g. ../typescript/bin/tsc) on Linux;
	// permit only bounded relative symlinks strictly inside allowed node_modules prefixes.
	const opts = { allowedPrefixes, allowRelativeSymlinks: allowedPrefixes.some((p) => p.endsWith('node_modules')) };
	if (format === 'zst') {
		if (process.platform !== 'win32') {
			const list = spawnSync('tar', ['--use-compress-program=zstd -d', '-tvf', archivePath], {
				encoding: 'utf8',
				maxBuffer: 256 * 1024 * 1024,
			});
			if (list.status === 0) {
				const check = validateTarEntryList(list.stdout, opts);
				if (!check.ok) throw new Error(`Unsafe tar entry rejected (${check.reason || 'invalid'}): ${check.unsafeEntry}`);
				const ex = spawnSync('tar', ['--use-compress-program=zstd -d -T0', '-xf', archivePath], {
					cwd: rootDir,
					encoding: 'utf8',
				});
				if (ex.status === 0) return;
			}
		}
		const tarPath = `${archivePath}.tar`;
		const z = spawnSync('zstd', ['-d', '-T0', '-q', '-f', archivePath, '-o', tarPath], { encoding: 'utf8' });
		if (z.status !== 0) throw new Error(`zstd decompress failed: ${z.stderr}`);
		try {
			const listTar = spawnSync('tar', ['-tvf', tarPath], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
			if (listTar.status !== 0) throw new Error(`tar list failed: ${listTar.stderr}`);
			const check = validateTarEntryList(listTar.stdout, opts);
			if (!check.ok) throw new Error(`Unsafe tar entry rejected (${check.reason || 'invalid'}): ${check.unsafeEntry}`);
			const t = spawnSync('tar', ['-xf', tarPath], { cwd: rootDir, encoding: 'utf8' });
			if (t.status !== 0) throw new Error(`tar extract failed: ${t.stderr}`);
		} finally {
			rmSync(tarPath, { force: true });
		}
		return;
	}
	const listFlag = format === 'tar' ? '-tvf' : '-tzvf';
	const exFlag = format === 'tar' ? '-xf' : '-xzf';
	const list = spawnSync('tar', [listFlag, archivePath], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
	if (list.status !== 0) throw new Error(`tar list failed: ${list.stderr}`);
	const check = validateTarEntryList(list.stdout, opts);
	if (!check.ok) throw new Error(`Unsafe tar entry rejected (${check.reason || 'invalid'}): ${check.unsafeEntry}`);
	const res = spawnSync('tar', [exFlag, archivePath], { cwd: rootDir, encoding: 'utf8' });
	if (res.status !== 0) throw new Error(`tar extract failed: ${res.stderr}`);
}

function putOnce(bucket, region, s3Key, filePath, contentType) {
	// For large (>256 MiB) archives, use s3api head-object guard + s3 cp multipart,
	// or s3api put-object --if-none-match '*' for objects <= 500 MiB.
	const size = statSync(filePath).size;
	if (size <= 500 * 1024 * 1024) {
		const shaBase64 = Buffer.from(sha256File(filePath), 'hex').toString('base64');
		const res = aws([
			's3api', 'put-object',
			'--bucket', bucket,
			'--key', s3Key,
			'--body', filePath,
			'--content-type', contentType,
			'--if-none-match', '*',
			'--checksum-algorithm', 'SHA256',
			'--checksum-sha256', shaBase64,
		], region);
		if (res.status === 0) return { written: true };
		if (/PreconditionFailed|412/.test(res.stderr || '')) return { written: false, existed: true };
		if (!/Unknown options/i.test(res.stderr || '')) {
			throw new Error(`s3api put-object failed for ${s3Key}: ${(res.stderr || '').trim()}`);
		}
	}
	// Large archive (>500 MiB) or older AWS CLI without --if-none-match: head-object guard + s3 cp
	const head = aws(['s3api', 'head-object', '--bucket', bucket, '--key', s3Key], region);
	if (head.status === 0) return { written: false, existed: true };
	const cp = aws(['s3', 'cp', filePath, `s3://${bucket}/${s3Key}`, '--only-show-errors'], region);
	if (cp.status !== 0) throw new Error(`s3 cp failed for ${s3Key}: ${(cp.stderr || '').trim()}`);
	return { written: true };
}

function tryDownload(bucket, region, s3Key, destPath) {
	const head = aws(['s3api', 'head-object', '--bucket', bucket, '--key', s3Key], region);
	if (head.status !== 0) return false;
	const cp = aws(['s3', 'cp', `s3://${bucket}/${s3Key}`, destPath, '--only-show-errors'], region);
	return cp.status === 0;
}

function detectFormat(preferred) {
	if (preferred === 'tar') return { ext: 'tar', format: 'tar' };
	if (hasZstd()) return { ext: 'tar.zst', format: 'zst' };
	if (process.platform === 'win32') return { ext: 'tar', format: 'tar' };
	return { ext: 'tar.gz', format: 'gz' };
}

export async function restoreIdeDeps({ rootDir = process.cwd(), osArch, buildFlags = '', env = process.env, preferredFormat }) {
	const cfg = resolveCacheConfig(env);
	if (cfg.disabled) return { hit: false, reason: 'disabled' };
	const { ext, format } = detectFormat(preferredFormat);
	const inputFiles = await collectIdeInputFiles(rootDir);
	const key = computeInputKey({
		rootDir,
		repo: 'fusion-ide',
		kind: 'deps',
		osArch,
		inputFiles,
		toolVersions: [`node:${process.version}`],
		imageDigest: env.CI_BUILDER_IMAGE_DIGEST || '',
		buildFlags: `${buildFlags};fmt=${format}`,
	});
	const { readBases } = cachePaths({ trustLevel: cfg.trustLevel, branchSlug: cfg.branchSlug, kind: 'deps', repo: 'fusion-ide', osArch, key, ext });
	const work = mkdtempSync(join(tmpdir(), 'fc-ide-cache-'));
	try {
		for (const base of readBases) {
			const metaPath = join(work, 'cache.meta.json');
			if (!tryDownload(cfg.bucket, cfg.region, `${base}.meta.json`, metaPath)) continue;
			let meta;
			try { meta = JSON.parse(readFileSync(metaPath, 'utf8')); } catch { continue; }
			const metaPlatform = meta.platform || meta.osArch;
			if (meta.key !== key || meta.kind !== 'deps' || meta.repo !== 'fusion-ide' || metaPlatform !== osArch) continue;
			const metaFmt = meta.format || format;
			if (metaFmt === 'zst' && !hasZstd()) continue;
			const metaExt = metaFmt === 'tar' ? 'tar' : `tar.${metaFmt}`;
			const archPath = join(work, `cache.${metaExt}`);
			if (!tryDownload(cfg.bucket, cfg.region, `${base}.${metaExt}`, archPath)) continue;
			const check = verifyArchiveDigest(archPath, meta);
			if (!check.ok) {
				console.warn(`[ci-cache] integrity check failed at ${base}: ${check.reason}; ignoring`);
				continue;
			}
			const allowedPrefixes = await allowedIdeCachePrefixes(rootDir);
			verifyAndUnpackArchive(rootDir, archPath, metaFmt, allowedPrefixes);
			console.log(`[ci-cache] HIT ${base}.${metaExt} (${(check.bytes / 1024 / 1024).toFixed(1)} MiB, sha256=${check.sha256.slice(0, 12)})`);
			return { hit: true, base, key, bytes: check.bytes, sha256: check.sha256 };
		}
		console.log(`[ci-cache] MISS deps/fusion-ide/${osArch}/${key.slice(0, 12)} (trust=${cfg.trustLevel})`);
		return { hit: false, key };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export async function saveIdeDeps({ rootDir = process.cwd(), osArch, buildFlags = '', env = process.env, preferredFormat }) {
	const cfg = resolveCacheConfig(env);
	if (cfg.disabled) return { saved: false, reason: 'disabled' };
	const { ext, format } = detectFormat(preferredFormat);
	const inputFiles = await collectIdeInputFiles(rootDir);
	const paths = await collectIdeNodeModulesPaths(rootDir);
	const key = computeInputKey({
		rootDir,
		repo: 'fusion-ide',
		kind: 'deps',
		osArch,
		inputFiles,
		toolVersions: [`node:${process.version}`],
		imageDigest: env.CI_BUILDER_IMAGE_DIGEST || '',
		buildFlags: `${buildFlags};fmt=${format}`,
	});
	const { writeBase } = cachePaths({ trustLevel: cfg.trustLevel, branchSlug: cfg.branchSlug, kind: 'deps', repo: 'fusion-ide', osArch, key, ext });
	if (aws(['s3api', 'head-object', '--bucket', cfg.bucket, '--key', `${writeBase}.meta.json`], cfg.region).status === 0) {
		console.log(`[ci-cache] EXISTS ${writeBase}.${ext} (write-once skip)`);
		return { saved: false, existed: true, key };
	}
	const work = mkdtempSync(join(tmpdir(), 'fc-ide-cache-'));
	try {
		const archPath = join(work, `cache.${ext}`);
		const metaPath = join(work, 'cache.meta.json');
		if (!packArchive(rootDir, paths, archPath, format)) {
			return { saved: false, empty: true, key };
		}
		const sha256 = sha256File(archPath);
		const bytes = statSync(archPath).size;
		const meta = {
			schemaVersion: 1,
			tier: cfg.trustLevel,
			kind: 'deps',
			repo: 'fusion-ide',
			platform: osArch,
			key,
			format,
			sha256,
			bytes,
			pathsCount: paths.length,
			sourceCommit: env.SOURCE_COMMIT || env.GITHUB_SHA || env.CODEBUILD_RESOLVED_SOURCE_VERSION || '',
			createdAt: new Date().toISOString(),
		};
		writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
		try {
			putOnce(cfg.bucket, cfg.region, `${writeBase}.${ext}`, archPath, 'application/octet-stream');
			const metaRes = putOnce(cfg.bucket, cfg.region, `${writeBase}.meta.json`, metaPath, 'application/json');
			console.log(`[ci-cache] ${metaRes.written ? 'SAVED' : 'EXISTS'} ${writeBase}.${ext} (${(bytes / 1024 / 1024).toFixed(1)} MiB, ${paths.length} dirs, sha256=${sha256.slice(0, 12)})`);
			return { saved: metaRes.written, existed: Boolean(metaRes.existed), key, bytes, sha256 };
		} catch (err) {
			console.warn(`[ci-cache] save skipped (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
			return { saved: false, refused: true, key };
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

function parseFlags(argv) {
	const flags = {};
	for (let i = 0; i < argv.length; i++) {
		if (argv[i].startsWith('--')) {
			flags[argv[i].slice(2)] = argv[i + 1] ?? '';
			i++;
		}
	}
	return flags;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [command, ...rest] = process.argv.slice(2);
	const flags = parseFlags(rest);
	const rootDir = flags['root'] ? resolve(flags['root']) : process.cwd();
	Promise.resolve().then(async () => {
		if (command === 'restore-ide-deps') {
			const res = await restoreIdeDeps({
				rootDir,
				osArch: flags.os || 'linux-x64',
				buildFlags: flags.flags || '',
				preferredFormat: flags.format || undefined,
			});
			if (flags['require-hit'] === '1' && !res.hit) process.exit(1);
		} else if (command === 'save-ide-deps') {
			await saveIdeDeps({
				rootDir,
				osArch: flags.os || 'linux-x64',
				buildFlags: flags.flags || '',
				preferredFormat: flags.format || undefined,
			});
		} else {
			console.error('Usage: node scripts/ci/ci-cache.mjs <restore-ide-deps|save-ide-deps> --os <os-arch> [--flags <str>] [--format <zst|gz|tar>] [--require-hit 1]');
			process.exit(2);
		}
	}).catch((err) => {
		console.error(`[ci-cache] ${err instanceof Error ? err.message : String(err)}`);
		if (command === 'restore-ide-deps' && flags['require-hit'] === '1') process.exit(1);
	});
}
