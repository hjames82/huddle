#!/usr/bin/env bash
# Copy uploaded files from the server's disk to the S3-compatible bucket (DigitalOcean Spaces, AWS S3,
# MinIO) set in Platform admin → Integrations → File storage, then (with --switch) send new files there.
# Safe to re-run: files already in the bucket are skipped. Local files are never deleted.
#   ./scripts/migrate-storage.sh --dry-run      # count what would be copied
#   ./scripts/migrate-storage.sh --switch       # copy, then switch the driver to S3
#   ./scripts/migrate-storage.sh --concurrency 8
set -euo pipefail
cd "$(dirname "$0")/.."
if docker compose ps --status running --services 2>/dev/null | grep -qx server; then
  docker compose exec -T server node_modules/.bin/tsx apps/server/src/cli/migrate-storage.ts "$@"
else
  # Not running in Docker: use this checkout (DATABASE_URL, UPLOAD_DIR and S3_* from the environment).
  pnpm --filter @huddle/server exec tsx src/cli/migrate-storage.ts "$@"
fi
