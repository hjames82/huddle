#!/usr/bin/env bash
# Backs up the database and uploaded files to ./backups/<timestamp>/
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DIR"
docker compose exec -T db pg_dump -U huddle -d huddle --format=custom > "$DIR/huddle.dump"
docker compose exec -T server tar -C /data -czf - uploads > "$DIR/uploads.tar.gz"
echo "Backup written to $DIR"
