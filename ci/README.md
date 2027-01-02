# Local FusionIDE validation and server builds

Run npm run ci:local manually on a local Docker host. It tests the committed HEAD archive. Use -- --ref <commit> to select another revision or -- --plan to inspect it. The pinned Linux image must be loaded locally. It needs the Node version in .nvmrc, native headers, Chromium and Xvfb. npm and the checksum-verified ripgrep download need network access. No registry pull or shared build cache runs.

Build an unsigned server with node scripts/ci/local-build-server.mjs --target <target> --ref <commit>. Add --plan to inspect without running. Use the approved release revision for the corresponding platform.

| Target | Host | Branch |
| --- | --- | --- |
| linux-x64 | Local Docker | linux-release |
| windows-x64 | Windows x64 with SDK and signtool | win-release |
| darwin-arm64 | Apple silicon with full history and current origin/mac-release | mac-release |

Native hosts require the exact Node in .nvmrc. Use an unprivileged build account without credentials. The macOS build checks ancestry before running candidate code. Output is out-local-server/<target>/fusionide-server-<target>.tar.gz. Hand the exact verified tarball to the separate trusted FusionClaw pack assembly, Ed25519 signing, checking and publication process. This repo has no deployment step.
