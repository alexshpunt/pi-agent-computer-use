#!/usr/bin/env bash
# Packs desktop-axi two times: for npm, and for Circus with the names of its commands.
# Usage: bash scripts/release/pack-desktop-axi.sh FOLDER
set -euo pipefail
mkdir -p "$1"
target=$(cd "$1" && pwd)
cd "$(dirname "$0")/../../packages/desktop-axi"
version=$(node -p 'require("./package.json").version')

# The build of the last pack stays in dist, so the one for npm comes last.
CIRCUS_NAMES=1 npm run build
mv "$(npm pack --ignore-scripts --silent --pack-destination "$target" | tail -1 | sed "s|^|$target/|")" "$target/circus-desktop.tgz"
npm run build
mv "$(npm pack --ignore-scripts --silent --pack-destination "$target" | tail -1 | sed "s|^|$target/|")" "$target/desktop-axi.tgz"

echo "tag=desktop-axi-v$version" | tee -a "${GITHUB_OUTPUT:-/dev/null}"
