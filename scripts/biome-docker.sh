#!/usr/bin/env sh
# Runs the project's Biome inside a Linux container, for machines where the
# native binary cannot run (Windows App Control blocks biome.exe on the one this
# was built on). Same version as package.json. Arguments go to `biome`, e.g.
#   scripts/biome-docker.sh check --write CLAUDE.md services/backend/src
#   scripts/biome-docker.sh check .
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').devDependencies['@biomejs/biome']")
repo=$(pwd -W 2>/dev/null || pwd)
MSYS_NO_PATHCONV=1 docker run --rm -v "$repo:/repo" -w /repo \
  node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c \
  sh -c "cd /tmp && npm i --silent --no-audit --no-fund @biomejs/biome@$version >/dev/null 2>&1 \
    && cd /repo && /tmp/node_modules/.bin/biome $*"
