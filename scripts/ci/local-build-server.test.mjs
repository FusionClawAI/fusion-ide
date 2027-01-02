import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_REPO_ROOT,
  FULL_LINUX_IMAGE,
  LINUX_RIPGREP_SHA256,
  localEngine,
  parseArgs,
  planServerBuild,
} from './local-build-server.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const scriptPath = join(here, 'local-build-server.mjs')

test('linux-x64 plan uses pinned full-linux-x64 image with --pull=never and zero AWS or signing calls', () => {
  const plan = planServerBuild({ repoRoot: DEFAULT_REPO_ROOT, target: 'linux-x64', ref: 'HEAD' })
  assert.match(plan.sha, /^[0-9a-f]{40}$/)
  assert.equal(plan.requiredNodeVersion, '24.18.0')
  assert.equal(plan.execution, 'docker')
  assert.equal(plan.image, FULL_LINUX_IMAGE)
  assert.equal(plan.archiveName, 'fusionide-server-linux-x64.tar.gz')
  assert.equal(plan.env.CI_CACHE_DISABLE, '1')
  assert.equal(plan.env.AWS_EC2_METADATA_DISABLED, 'true')
  assert.equal(plan.env.ELECTRON_SKIP_BINARY_DOWNLOAD, '1')
  assert.equal(plan.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD, '1')
  assert.equal(plan.env.ONNXRUNTIME_NODE_INSTALL, 'skip')
  assert.ok(plan.dockerArgs.includes('--pull=never'))
  assert.ok(plan.dockerArgs.includes('--security-opt=no-new-privileges'))
  assert.ok(plan.script.includes(LINUX_RIPGREP_SHA256))
  assert.ok(plan.script.includes('node build/fusionide/apply-product-overlay.mjs --check'))
  assert.ok(plan.script.includes('npm run gulp -- vscode-reh-web-linux-x64-min'))
  assert.ok(plan.script.includes('out/server-main.js'))
  assert.doesNotMatch(plan.script, /\baws\s|secretsmanager|start-build|start-pipeline-execution|s3\s+cp|publish-pack/i)
})

test('windows-x64 plan runs natively without AWS, choco, C:\\fusionide-tools wipes, or signing keys', () => {
  const plan = planServerBuild({ repoRoot: DEFAULT_REPO_ROOT, target: 'windows-x64', ref: 'HEAD' })
  assert.match(plan.sha, /^[0-9a-f]{40}$/)
  assert.equal(plan.requiredNodeVersion, '24.18.0')
  assert.equal(plan.execution, 'host-windows')
  assert.equal(plan.image, null)
  assert.equal(plan.dockerArgs, null)
  assert.equal(plan.archiveName, 'fusionide-server-windows-x64.tar.gz')
  assert.equal(plan.env.CI_CACHE_DISABLE, '1')
  assert.equal(plan.env.AWS_EC2_METADATA_DISABLED, 'true')
  const rendered = JSON.stringify(plan.steps)
  assert.ok(rendered.includes('apply-product-overlay.mjs'))
  assert.ok(rendered.includes('--check'))
  assert.ok(rendered.includes('vscode-reh-web-win32-x64-min'))
  assert.doesNotMatch(rendered, /\baws\b|choco|fusionide-tools|secretsmanager|publish/i)
})

test('argument parsing and local Docker engine checks reject unsafe values', () => {
  assert.deepEqual(parseArgs(['--target', 'linux-x64', '--plan']), {
    target: 'linux-x64',
    ref: 'HEAD',
    outDir: '',
    plan: true,
    help: false,
  })
  assert.throws(() => parseArgs(['--target', 'darwin-arm64']), /Unsupported --target/)
  assert.throws(() => parseArgs(['--target', 'linux-x64', '--unknown']), /Unknown argument/)
  assert.equal(localEngine('unix:///var/run/docker.sock'), 'unix:///var/run/docker.sock')
  assert.equal(localEngine('npipe:////./pipe/dockerDesktopLinuxEngine'), 'npipe:////./pipe/dockerDesktopLinuxEngine')
  assert.throws(() => localEngine('tcp://127.0.0.1:2375'), /local Docker engine/)
  assert.throws(() => localEngine('ssh://builder.internal'), /local Docker engine/)
})

test('CLI --plan prints deterministic JSON for both local targets', () => {
  for (const target of ['linux-x64', 'windows-x64']) {
    const out = execFileSync(process.execPath, [scriptPath, '--target', target, '--plan'], {
      cwd: DEFAULT_REPO_ROOT,
      windowsHide: true,
      encoding: 'utf8',
    })
    const parsed = JSON.parse(out)
    assert.equal(parsed.target, target)
    assert.match(parsed.sha, /^[0-9a-f]{40}$/)
  }
})

test('trial pipeline template and macOS workflow remain manual-only with zero automatic push triggers', () => {
  const trialTemplate = readFileSync(
    resolve(DEFAULT_REPO_ROOT, 'cloud', 'fusionide-trial-pipeline', 'serverless-trial.yml'),
    'utf8',
  )
  assert.doesNotMatch(trialTemplate, /^\s*Triggers\s*:/m)
  assert.doesNotMatch(trialTemplate, /AWS::CodePipeline::Pipeline/)
  assert.doesNotMatch(trialTemplate, /^\s*Webhook\s*:/m)
  assert.doesNotMatch(trialTemplate, /FilterGroups/)

  const macWorkflow = readFileSync(
    resolve(DEFAULT_REPO_ROOT, '.github', 'workflows', 'macos-fusionide-pack.yml'),
    'utf8',
  )
  assert.match(macWorkflow, /^on:\r?\n\s+workflow_dispatch:/m)
  assert.doesNotMatch(macWorkflow, /^\s+(?:push|pull_request|schedule)\s*:/m)
})
