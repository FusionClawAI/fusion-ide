// Local PC reh-web server builder for FusionIDE (linux-x64 via pinned Docker, Windows x64 and macOS arm64 native).
// Produces an unsigned server tarball only. Assembly, Ed25519 signing, and publication stay in
// FusionClaw's pack tooling (npm run fusionide:pack:build / sign / publish / check).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_REPO_ROOT = resolve(here, '..', '..')

// Pinned full-linux-x64 builder image loaded on the local PC.
export const FULL_LINUX_IMAGE =
  '494378025116.dkr.ecr.us-east-1.amazonaws.com/fusionclaw-ci-builders@sha256:86bd032d6a0194823cf1bb717173072c66c53030786e85f40eac4d7302720d06'

export const LINUX_RIPGREP_URL =
  'https://github.com/microsoft/ripgrep-prebuilt/releases/download/v15.0.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz'
export const LINUX_RIPGREP_SHA256 =
  '4499958bfd5252df3d9e7504127fd448e4a14fbf2805ef4f14baaa1bcf775188'
export const WINDOWS_RIPGREP_URL =
  'https://github.com/microsoft/ripgrep-prebuilt/releases/download/v15.0.1/ripgrep-v15.0.1-x86_64-pc-windows-msvc.zip'

const SHA_PATTERN = /^[0-9a-f]{40}$/

export const TARGETS = Object.freeze({
  validation: Object.freeze({ target: 'validation', execution: 'docker', image: FULL_LINUX_IMAGE }),
  'darwin-arm64': Object.freeze({
    target: 'darwin-arm64',
    gulpTask: 'vscode-reh-web-darwin-arm64-min',
    treeDir: 'vscode-reh-web-darwin-arm64',
    archiveName: 'fusionide-server-darwin-arm64.tar.gz',
    execution: 'host-mac',
    image: null,
  }),
  'linux-x64': Object.freeze({
    target: 'linux-x64',
    gulpTask: 'vscode-reh-web-linux-x64-min',
    treeDir: 'vscode-reh-web-linux-x64',
    archiveName: 'fusionide-server-linux-x64.tar.gz',
    execution: 'docker',
    image: FULL_LINUX_IMAGE,
  }),
  'windows-x64': Object.freeze({
    target: 'windows-x64',
    gulpTask: 'vscode-reh-web-win32-x64-min',
    treeDir: 'vscode-reh-web-win32-x64',
    archiveName: 'fusionide-server-windows-x64.tar.gz',
    execution: 'host-windows',
    image: null,
  }),
})

export function localEngine(endpoint) {
  if (typeof endpoint !== 'string' || !/^(?:unix:\/\/\/[^\r\n]+|npipe:\/\/\/\/\.\/pipe\/docker[\w.-]*)$/.test(endpoint)) {
    throw new Error('A local Docker engine is required')
  }
  return endpoint
}

export function parseArgs(argv) {
  const parsed = { target: '', ref: 'HEAD', outDir: '', plan: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--plan') {
      parsed.plan = true
    } else if (arg === '--help' || arg === '-h') {
      parsed.help = true
    } else if (arg === '--target' || arg === '--ref' || arg === '--out') {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`)
      i += 1
      if (arg === '--target') parsed.target = value
      else if (arg === '--ref') parsed.ref = value
      else parsed.outDir = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!parsed.help && !Object.hasOwn(TARGETS, parsed.target)) {
    throw new Error(`Unsupported --target "${parsed.target}". Expected one of: ${Object.keys(TARGETS).join(', ')}`)
  }
  return parsed
}

function readGit(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], {
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  }).trim()
}

export function buildLinuxScript(spec, requiredNodeVersion) {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `REQ_NODE=${JSON.stringify(requiredNodeVersion)}`,
    'if [ "$(node -v 2>/dev/null || true)" != "v${REQ_NODE}" ]; then',
    '  if [ -x "/opt/node-${REQ_NODE}/bin/node" ]; then',
    '    export PATH="/opt/node-${REQ_NODE}/bin:$PATH"',
    '  fi',
    'fi',
    'if [ "$(node -v 2>/dev/null || true)" != "v${REQ_NODE}" ]; then',
    '  echo "Expected Node v${REQ_NODE}, found $(node -v 2>/dev/null || echo missing)" >&2',
    '  exit 1',
    'fi',
    'if ! pkg-config --exists krb5 xkbfile libsecret-1 2>/dev/null; then',
    '  echo "Pinned full-linux-x64 builder image is missing required native headers (krb5, xkbfile, libsecret-1)" >&2',
    '  exit 1',
    'fi',
    'mkdir -p /workspace/fusion-ide',
    'tar -xf /input/source.tar -C /workspace/fusion-ide',
    'cd /workspace/fusion-ide',
    'git init -q .',
    'mkdir -p /tmp/vscode-ripgrep-cache-1.17.1',
    'RG_TAR=/tmp/vscode-ripgrep-cache-1.17.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz',
    `curl --fail --location --retry 3 ${JSON.stringify(LINUX_RIPGREP_URL)} --output "$RG_TAR"`,
    `echo ${JSON.stringify(`${LINUX_RIPGREP_SHA256}  /tmp/vscode-ripgrep-cache-1.17.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz`)} | sha256sum --check -`,
    ...(spec.target === 'validation' ? [
      'command -v xvfb-run',
      'npm ci',
      'node scripts/ci/run-validation-parallel.mjs',
    ] : [
      'npm ci --prefix build',
      'node build/npm/preinstall.ts',
      'npm ci',
      'node build/fusionide/apply-product-overlay.mjs',
      'node build/fusionide/apply-product-overlay.mjs --check',
      `npm run gulp -- ${spec.gulpTask}`,
      `test -f "../${spec.treeDir}/out/server-main.js"`,
      'if command -v pigz >/dev/null 2>&1; then',
      `  tar -I "pigz -1" -cf "/output/${spec.archiveName}" -C .. "${spec.treeDir}"`,
      'else',
      `  tar -czf "/output/${spec.archiveName}" -C .. "${spec.treeDir}"`,
      'fi',
      `ls -lh "/output/${spec.archiveName}"`,
    ]),
    '',
  ].join('\n')
}

export function buildNativeSteps(spec) {
  return [
    { label: 'git init', cmd: 'git', args: ['init', '-q', '.'] },
    { label: 'npm ci (build)', cmd: 'npm', args: ['ci', '--prefix', 'build'] },
    { label: 'preinstall', cmd: 'node', args: ['build/npm/preinstall.ts'] },
    { label: 'npm ci (root)', cmd: 'npm', args: ['ci'] },
    { label: 'product overlay', cmd: 'node', args: ['build/fusionide/apply-product-overlay.mjs'] },
    { label: 'overlay check', cmd: 'node', args: ['build/fusionide/apply-product-overlay.mjs', '--check'] },
    { label: `gulp ${spec.gulpTask}`, cmd: 'npm', args: ['run', 'gulp', '--', spec.gulpTask] },
  ]
}

export function planServerBuild({ repoRoot = DEFAULT_REPO_ROOT, target, ref = 'HEAD', outDir = '' }) {
  const spec = TARGETS[target]
  if (!Object.hasOwn(TARGETS, target)) {
    throw new Error(`Unsupported target "${target}". Expected one of: ${Object.keys(TARGETS).join(', ')}`)
  }
  const root = resolve(repoRoot)
  const sha = readGit(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])
  if (!SHA_PATTERN.test(sha)) throw new Error(`Unable to resolve commit SHA for ref "${ref}"`)
  const tree = readGit(root, ['rev-parse', `${sha}^{tree}`])
  const requiredNodeVersion = readGit(root, ['show', `${sha}:.nvmrc`]).trim()
  if (!/^\d+\.\d+\.\d+$/.test(requiredNodeVersion)) {
    throw new Error(`Unexpected .nvmrc version at ${sha}: ${requiredNodeVersion}`)
  }

  const outputDir = resolve(outDir || join(root, 'out-local-server', spec.target))
  if (spec.execution === 'docker' && outputDir.includes(',')) {
    throw new Error('Output directory path must not contain commas for Docker bind mounts')
  }
  const outputArchive = spec.archiveName ? join(outputDir, spec.archiveName) : null

  const env = {
    CI: '1',
    CI_CACHE_DISABLE: '1',
    AWS_EC2_METADATA_DISABLED: 'true',
    ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    ONNXRUNTIME_NODE_INSTALL: 'skip',
    SOURCE_COMMIT: sha,
    npm_config_arch: target === 'darwin-arm64' ? 'arm64' : 'x64',
    NODE_OPTIONS: '--max-old-space-size=12288',
    FUSIONIDE_TARGET: spec.target,
    FUSIONIDE_GULP_TASK: spec.gulpTask || '',
    FUSIONIDE_TREE_DIR: spec.treeDir || '',
    ...(spec.execution === 'docker' ? { npm_config_cache: '/tmp/npm-cache' } : {}),
  }

  const dockerArgs = spec.execution === 'docker'
    ? [
        'run',
        '--rm',
        '--init',
        '--pull=never',
        '--network=bridge',
        '--security-opt=no-new-privileges',
        '--cpus=8',
        '--memory=20g',
        '--pids-limit=2048',
        '--tmpfs',
        '/workspace:rw,exec,nosuid,nodev,size=12g',
        '--tmpfs',
        '/tmp:rw,exec,nosuid,nodev,size=4g',
        '--mount',
        'type=bind,source=<inputDir>,target=/input,readonly',
        '--mount',
        `type=bind,source=${outputDir},target=/output`,
        ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        '--entrypoint',
        '/bin/bash',
        spec.image,
        '/input/build-server.sh',
      ]
    : null

  return {
    target: spec.target,
    sha,
    tree,
    requiredNodeVersion,
    execution: spec.execution,
    image: spec.image,
    gulpTask: spec.gulpTask,
    treeDir: spec.treeDir,
    archiveName: spec.archiveName,
    outputDir,
    outputArchive,
    env,
    dockerArgs,
    script: spec.execution === 'docker' ? buildLinuxScript(spec, requiredNodeVersion) : null,
    steps: spec.execution === 'docker' ? null : buildNativeSteps(spec),
    signing: 'none (assembly, Ed25519 signing, and publication stay in fusionclaw pack tooling)',
    handoff: !outputArchive ? [] : [
      `npm run fusionide:pack:build -- --target ${spec.target} --server-tarball "${outputArchive}"`,
      'npm run fusionide:pack:sign',
      'npm run fusionide:pack:check',
    ],
  }
}

function ensureDockerImage(host, image) {
  const result = spawnSync('docker', ['--host', localEngine(host), 'image', 'inspect', image], {
    stdio: 'ignore',
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Local builder image unavailable. Load the pinned image on this PC first: ${image}`)
  }
}

function resolveDockerHost() {
  const raw = process.env.DOCKER_HOST || execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
    windowsHide: true,
    encoding: 'utf8',
  }).trim()
  return localEngine(raw)
}

function findLocalSignToolDir() {
  const roots = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files (x86)\\Windows Kits\\8.1\\bin',
    'C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit',
    'C:\\Program Files\\Microsoft Visual Studio',
    'C:\\Program Files (x86)\\Microsoft Visual Studio',
    'C:\\Program Files (x86)\\Microsoft SDKs',
  ]
  const found = []
  function scan(dir, depth) {
    if (depth > 5 || !existsSync(dir)) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (/^arm/i.test(entry.name)) continue
        scan(full, depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase() === 'signtool.exe') {
        found.push(dirname(full))
      }
    }
  }
  for (const r of roots) scan(r, 0)
  found.sort((a, b) => Number(/\\x64$/i.test(b)) - Number(/\\x64$/i.test(a)))
  return found[0] || null
}

function runChecked(cmd, args, options) {
  const useShell = process.platform === 'win32' && cmd === 'npm'
  const result = spawnSync(useShell ? 'cmd.exe' : cmd, useShell ? ['/d', '/c', 'npm.cmd', ...args] : args, {
    stdio: 'inherit',
    windowsHide: true,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

export function runLocalServerBuild({ repoRoot = DEFAULT_REPO_ROOT, target, ref = 'HEAD', outDir = '', plan = false }) {
  const buildPlan = planServerBuild({ repoRoot, target, ref, outDir })
  if (plan) return buildPlan

  const root = resolve(repoRoot)
  mkdirSync(buildPlan.outputDir, { recursive: true })

  if (buildPlan.execution === 'docker') {
    const host = resolveDockerHost()
    ensureDockerImage(host, buildPlan.image)
    const tempDir = mkdtempSync(join(tmpdir(), 'fusionide-local-linux-'))
    if (tempDir.includes(',')) {
      rmSync(tempDir, { recursive: true, force: true })
      throw new Error('Temporary staging path contains commas')
    }
    try {
      const sourceTar = join(tempDir, 'source.tar')
      readGit(root, ['archive', `--output=${sourceTar}`, '--format=tar', buildPlan.sha])
      writeFileSync(join(tempDir, 'build-server.sh'), buildPlan.script.replace(/\r\n/g, '\n'), 'utf8')
      const args = buildPlan.dockerArgs.map((arg) =>
        arg === 'type=bind,source=<inputDir>,target=/input,readonly'
          ? `type=bind,source=${tempDir},target=/input,readonly`
          : arg,
      )
      runChecked('docker', ['--host', host, ...args], { cwd: root })
    } finally {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 })
    }
    if (buildPlan.outputArchive && !existsSync(buildPlan.outputArchive)) {
      throw new Error(`Expected archive was not produced: ${buildPlan.outputArchive}`)
    }
    return buildPlan
  }

  const mac = buildPlan.execution === 'host-mac'
  if (mac ? process.platform !== 'darwin' || process.arch !== 'arm64' : process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Native host required for ' + target)
  }
  if (mac) {
    if (readGit(root, ['rev-parse', '--is-shallow-repository']) !== 'false') throw new Error('Full history required')
    readGit(root, ['merge-base', '--is-ancestor', buildPlan.sha, 'refs/remotes/origin/mac-release'])
  }
  if (process.version !== `v${buildPlan.requiredNodeVersion}`) {
    throw new Error(`Expected Node v${buildPlan.requiredNodeVersion} (from .nvmrc), running ${process.version}`)
  }
  const tar = mac ? 'tar' : 'tar.exe'
  const signToolDir = mac ? null : findLocalSignToolDir()
  if (!mac && !signToolDir) {
    throw new Error('Windows SDK signtool.exe not found locally (install Windows 10/11 SDK; local builder does not run choco)')
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'fusionide-local-native-'))
  const sourceDir = join(tempRoot, 'fusion-ide')
  const sourceTar = join(tempRoot, 'source.tar')
  try {
    mkdirSync(sourceDir, { recursive: true })
    readGit(root, ['archive', `--output=${sourceTar}`, '--format=tar', buildPlan.sha])
    runChecked(tar, ['-xf', sourceTar, '-C', sourceDir], { cwd: tempRoot })
    rmSync(sourceTar, { force: true })

    if (!mac) {
      const rgDir = join(tmpdir(), 'vscode-ripgrep-cache-1.17.1')
      mkdirSync(rgDir, { recursive: true })
      const rgZip = join(rgDir, 'ripgrep-v15.0.1-x86_64-pc-windows-msvc.zip')
      if (!existsSync(rgZip)) {
        runChecked('curl.exe', ['--fail', '--location', '--retry', '3', WINDOWS_RIPGREP_URL, '--output', rgZip], { cwd: tempRoot })
      }
    }

    const childEnv = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USERPROFILE|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|SystemRoot|ProgramFiles.*|ComSpec|PATHEXT|LANG)$/i.test(key))),
      ...buildPlan.env,
      PATH: mac ? process.env.PATH : `${signToolDir};${process.env.PATH || ''}`,
    }
    for (const step of buildPlan.steps) {
      runChecked(step.cmd, step.args, { cwd: sourceDir, env: childEnv })
    }

    const serverEntry = join(tempRoot, buildPlan.treeDir, 'out', 'server-main.js')
    if (!existsSync(serverEntry)) {
      throw new Error(`reh-web server entry not produced at ${serverEntry}`)
    }
    runChecked(tar, ['-czf', buildPlan.outputArchive, '-C', tempRoot, buildPlan.treeDir], { cwd: tempRoot })
  } finally {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3 })
  }

  if (!existsSync(buildPlan.outputArchive)) {
    throw new Error(`Expected archive was not produced: ${buildPlan.outputArchive}`)
  }
  return buildPlan
}

function usage() {
  return [
    'Usage: node scripts/ci/local-build-server.mjs --target <validation|linux-x64|windows-x64|darwin-arm64> [--ref <git-ref>] [--out <dir>] [--plan]',
    '',
    'Validates or builds an unsigned FusionIDE reh-web server tarball locally.',
  ].join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parsed = parseArgs(process.argv.slice(2))
  if (parsed.help) {
    console.log(usage())
  } else {
    const result = runLocalServerBuild(parsed)
    console.log(JSON.stringify(result, null, 2))
  }
}
