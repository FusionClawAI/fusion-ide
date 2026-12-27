#!/usr/bin/env bash
set -euo pipefail

# Build the Code - OSS reh-web server tree for linux-x64 using shared full-linux-x64
# builder image + verified ci-cache/v1/ nested node_modules cache + pigz archiving.
export ELECTRON_SKIP_BINARY_DOWNLOAD='1'
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD='1'
export ONNXRUNTIME_NODE_INSTALL='skip'
export npm_config_arch='x64'
export NODE_OPTIONS='--max-old-space-size=12288'

REQ_NODE="$(tr -d '\r\n' < .nvmrc)"
if [ "$(node -v 2>/dev/null || true)" != "v${REQ_NODE}" ]; then
  if [ -x "/opt/node-${REQ_NODE}/bin/node" ]; then
    export PATH="/opt/node-${REQ_NODE}/bin:$PATH"
  elif command -v n >/dev/null 2>&1; then
    n "${REQ_NODE}"
  fi
fi

if ! pkg-config --exists krb5 xkbfile libsecret-1 2>/dev/null; then
  apt-get update -qq
  apt-get install -y --no-install-recommends pkg-config libkrb5-dev libxkbfile-dev libx11-dev libsecret-1-dev libgbm1 build-essential python3
fi

export CI_CACHE_TRUST_LEVEL="${CI_CACHE_TRUST_LEVEL:-trial}"
export CI_CACHE_BRANCH_SLUG="${CI_CACHE_BRANCH_SLUG:-branch}"
GULP_TASK="${FUSIONIDE_GULP_TASK:-vscode-reh-web-linux-x64-min}"
TREE_DIR="${FUSIONIDE_TREE_DIR:-vscode-reh-web-linux-x64}"
TARGET="${FUSIONIDE_TARGET:-linux-x64}"

if [ ! -d .git ]; then
  git init -q .
fi

if node scripts/ci/ci-cache.mjs restore-ide-deps --os linux-x64 --flags "reh-web-linux-x64" --require-hit 1; then
  echo "[ide-linux] restored verified nested node_modules + native addons cache"
else
  # Prime locked ripgrep asset with SHA-256 verification so unauthenticated GitHub API is avoided
  mkdir -p /tmp/vscode-ripgrep-cache-1.17.1
  curl --fail --location --retry 3 https://github.com/microsoft/ripgrep-prebuilt/releases/download/v15.0.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz --output /tmp/vscode-ripgrep-cache-1.17.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz
  echo '4499958bfd5252df3d9e7504127fd448e4a14fbf2805ef4f14baaa1bcf775188  /tmp/vscode-ripgrep-cache-1.17.1/ripgrep-v15.0.1-x86_64-unknown-linux-musl.tar.gz' | sha256sum --check -
  npm ci --prefix build
  node build/npm/preinstall.ts
  npm ci
  node scripts/ci/ci-cache.mjs save-ide-deps --os linux-x64 --flags "reh-web-linux-x64"
fi

node build/fusionide/apply-product-overlay.mjs
node build/fusionide/apply-product-overlay.mjs --check
npm run gulp -- "$GULP_TASK"
test -f "../$TREE_DIR/out/server-main.js"

OUT_TAR="${CODEBUILD_SRC_DIR:-$PWD}/fusionide-server-${TARGET}.tar.gz"
if command -v pigz >/dev/null 2>&1; then
  tar -I 'pigz -1' -cf "$OUT_TAR" -C .. "$TREE_DIR"
else
  tar -czf "$OUT_TAR" -C .. "$TREE_DIR"
fi
ls -lh "$OUT_TAR"
