#!/usr/bin/env bash
# Run from the repository root after building dist.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
version=$(node -p 'require("./package.json").version')
npm pack --ignore-scripts --silent --pack-destination "$scratch"
(
  cd "$scratch"
  printf '%s\n' '{"name":"nps-consumer","private":true}' > package.json
  npm install --ignore-scripts --no-audit --no-fund ./*.tgz
  npm audit --omit=dev
  bin="$PWD/node_modules/.bin/nps"
  test "$("$bin" --version)" = "$version"
  "$bin" --help >/dev/null
  "$bin" completions bash >/dev/null
  "$bin" alias >/dev/null

  # Exercise npm and machine-readable output without installing third-party code.
  mkdir fixture demo
  printf '%s\n' '{"name":"nps-fixture","version":"1.0.0"}' > fixture/package.json
  cd demo
  printf '%s\n' '{"name":"demo","private":true}' > package.json
  npm_config_offline=true npm_config_audit=false "$bin" install --pm npm --json \
    --ignore-scripts -y file:../fixture > report.json
  node -e '
    const assert = require("node:assert/strict");
    assert.equal(require("./report.json").packages.length, 1);
    assert.equal(require("./node_modules/nps-fixture/package.json").version, "1.0.0");
  '
)
