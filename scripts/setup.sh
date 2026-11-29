#!/usr/bin/env bash
# One-command install of Huddle in Docker.
#   ./scripts/setup.sh                      → local machine, http://localhost:8080
#   ./scripts/setup.sh chat.example.com     → server with a domain, automatic HTTPS
set -euo pipefail
cd "$(dirname "$0")/.."

command -v docker >/dev/null || { echo "Docker is not installed: https://docs.docker.com/get-docker/"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 is required (included with Docker Desktop)."; exit 1; }

DOMAIN="${1:-}"
rand() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [[ -f .env ]]; then
  echo "Using existing .env (delete it to regenerate secrets)."
else
  cp .env.example .env
  sed -i.bak "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(rand)/; s/^JWT_SECRET=.*/JWT_SECRET=$(rand)/" .env
  if [[ -n "$DOMAIN" ]]; then
    sed -i.bak "s|^SITE_ADDRESS=.*|SITE_ADDRESS=$DOMAIN|; s|^HTTP_PORT=.*|HTTP_PORT=80|; s|^HTTPS_PORT=.*|HTTPS_PORT=443|; s|^APP_URL=.*|APP_URL=https://$DOMAIN|" .env
  fi
  rm -f .env.bak
  chmod 600 .env
  echo "Created .env with fresh secrets."
fi

docker compose up -d --build
echo
echo "Waiting for Huddle to become healthy..."
for _ in $(seq 1 60); do
  if docker compose ps server --format '{{.Health}}' 2>/dev/null | grep -q healthy; then break; fi
  sleep 2
done
docker compose ps
URL=$(grep '^APP_URL=' .env | cut -d= -f2-)
echo
echo "Huddle is running at: $URL"
echo "Create your account there, then create your workspace."
echo "Optional demo data: ./scripts/seed-demo.sh"
