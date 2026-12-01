#!/usr/bin/env bash
# Make an existing Broken account a platform admin (access to the Platform console at /platform).
#   ./scripts/make-platform-admin.sh you@example.com
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <email>" >&2
  exit 2
fi
docker compose exec -T server node_modules/.bin/tsx apps/server/src/cli/make-platform-admin.ts "$1"
