#!/usr/bin/env bash
# Restores a backup made by backup.sh:  ./scripts/restore.sh backups/20260101-120000
# WARNING: replaces the current database and uploaded files.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${1:?Usage: restore.sh backups/<timestamp>}"
read -r -p "This replaces all current Broken data with $DIR. Type 'restore' to continue: " ok
[[ "$ok" == "restore" ]] || { echo "Cancelled."; exit 1; }
docker compose stop server web
docker compose exec -T db pg_restore -U huddle -d huddle --clean --if-exists --no-owner < "$DIR/huddle.dump"
docker compose start server
docker compose exec -T server sh -c 'rm -rf /data/uploads && tar -C /data -xzf -' < "$DIR/uploads.tar.gz"
docker compose start web
echo "Restored from $DIR"
