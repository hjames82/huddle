#!/usr/bin/env bash
# Adds an "Acme Inc" demo workspace. Sign in as ada@acme.test / password123.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec server node_modules/.bin/tsx apps/server/src/seed.ts
