#!/usr/bin/env bash
# Run a command inside the Playwright image (Node + browsers) with the repo mounted.
# Usage: scripts/docker.sh npm ci | scripts/docker.sh npm run dev | scripts/docker.sh npx playwright test
#
# Linux only for the dev server: the container uses host networking, so a browser
# on the host reaches the dev server at 127.0.0.1. Docker Desktop on macOS and
# Windows does not provide host networking by default.
set -euo pipefail
IMAGE="mcr.microsoft.com/playwright:v1.64.1-noble"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The npm cache lives in a host folder that the current user owns. A named Docker
# volume would belong to root, and npm (which runs as the current user) could not write to it.
NPM_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/usgs-lidar-stream/npm"
mkdir -p "$NPM_CACHE"
TTY_FLAGS=""
if [ -t 0 ] && [ -t 1 ]; then TTY_FLAGS="-it"; fi
exec docker run --rm $TTY_FLAGS \
  --user "$(id -u):$(id -g)" \
  --network host \
  --ipc host \
  -e HOME=/tmp/home \
  -e CI="${CI:-}" \
  -e E2E_PORT="${E2E_PORT:-}" \
  -v "$NPM_CACHE":/tmp/home/.npm \
  -v "$ROOT":/app -w /app \
  "$IMAGE" "$@"
