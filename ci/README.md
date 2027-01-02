# FusionIDE automation

`main` is development. Automatic AWS CodePipeline triggers on `win-release`,
`linux-release`, and `mac-release` are disabled in
`FusionClawAI/fusionclaw/cloud/fusionclaw-fusionide-pipeline` (`Triggers`
removed, `DetectChanges: false`, `RestartExecutionOnUpdate: false`, and
`Build`/`Publish` stages held closed via `DisableInboundStageTransitions`) so
pushes and template deployments incur zero AWS CI cost.

## Local PC validation and server builds

| Workload | Local / manual entrypoint |
| --- | --- |
| PR / `main` validation | `node cloud/fusionclaw-ci/scripts/local-ci.mjs fusion-ide <checkout> <sha>` (from FusionClaw desktop repo) |
| `linux-x64` reh-web server | `fcrun -- node scripts/ci/local-build-server.mjs --target linux-x64 [--ref <sha>] [--out <dir>]` |
| `windows-x64` reh-web server | `fcrun -- node scripts/ci/local-build-server.mjs --target windows-x64 [--ref <sha>] [--out <dir>]` |
| `darwin-arm64` reh-web server | Manual `workflow_dispatch` on `.github/workflows/macos-fusionide-pack.yml` |
| Pack assemble / sign / publish / check | `npm run fusionide:pack:build` / `sign` / `publish` / `check` (from FusionClaw desktop repo) |

Pass `--plan` to `scripts/ci/local-build-server.mjs` to inspect the exact
commit, container/host environment, and commands without running a build.
Server builders never hold signing keys or publish permissions; assembly,
Ed25519 signing, and publication stay strictly separated in FusionClaw's
pack tooling.

The isolated `cloud/fusionide-trial-pipeline/serverless-trial.yml` CodeBuild
projects have no webhooks or automatic triggers and remain manual-only.

The old `release-fusionide-pack.yml` duplicated the AWS pipeline and failed
checking out private tooling. It and the inherited upstream Actions workflows
are removed. Upstream Microsoft runner pools, Copilot performance/setup,
telemetry, MSRC policies and Azure screenshot services are not deployed for
FusionIDE. Consult Git history for those upstream definitions.

GitHub Actions may only contain native macOS release workflows. Do not import
upstream workflows when updating the fork. `macos-fusionide-pack.yml` builds
the native Darwin server and uploads it to private S3 staging. It has no
permission to publish or read the pack signing key.
