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
  sed -i.bak "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(rand)/; s/^JWT_SECRET=.*/JWT_SECRET=$(rand)/; s/^SECRETS_KEY=.*/SECRETS_KEY=$(rand)/" .env
  if [[ -z "$DOMAIN" ]]; then
    # Local install: catch all emails in the Mailpit test inbox (http://localhost:8025).
    sed -i.bak "s#^SMTP_URL=.*#SMTP_URL=smtp://mailpit:1025#" .env
    printf '\n# Local email test inbox (Mailpit): http://localhost:8025\nCOMPOSE_PROFILES=mail\n' >> .env
  fi
  if [[ -n "$DOMAIN" ]]; then
    sed -i.bak "s|^SITE_ADDRESS=.*|SITE_ADDRESS=$DOMAIN|; s|^HTTP_PORT=.*|HTTP_PORT=80|; s|^HTTPS_PORT=.*|HTTPS_PORT=443|; s|^APP_URL=.*|APP_URL=https://$DOMAIN|" .env
  fi
  rm -f .env.bak
  chmod 600 .env
  echo "Created .env with fresh secrets."
fi

# huddles: LiveKit keys (also added to an existing .env that doesn't have them yet).
if ! grep -q '^LIVEKIT_API_KEY=.\+' .env; then
  grep -q '^LIVEKIT_API_KEY=' .env || printf '\n# Huddles (LiveKit media server), see DEPLOY.md → Huddles\nLIVEKIT_API_KEY=\nLIVEKIT_API_SECRET=\nLIVEKIT_URL=\nLIVEKIT_NODE_IP=\nLIVEKIT_USE_EXTERNAL_IP=false\n' >> .env
  KEY="API$(head -c 9 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  APPURL=$(grep '^APP_URL=' .env | cut -d= -f2-)
  WSURL="$(echo "$APPURL" | sed 's#^http#ws#')/livekit"
  sed -i.bak "s#^LIVEKIT_API_KEY=.*#LIVEKIT_API_KEY=$KEY#; s#^LIVEKIT_API_SECRET=.*#LIVEKIT_API_SECRET=$(rand)#; s#^LIVEKIT_URL=\$#LIVEKIT_URL=$WSURL#" .env
  if [[ "$APPURL" == https://* ]]; then
    sed -i.bak "s#^LIVEKIT_USE_EXTERNAL_IP=.*#LIVEKIT_USE_EXTERNAL_IP=true#; s#^LIVEKIT_NODE_IP=.*#LIVEKIT_NODE_IP=#" .env
  else
    sed -i.bak "s#^LIVEKIT_NODE_IP=\$#LIVEKIT_NODE_IP=127.0.0.1#" .env
  fi
  rm -f .env.bak
  echo "Generated LiveKit keys for huddles (LIVEKIT_URL=$WSURL)."
fi

# Local installs: if the web port is taken (e.g. by another project), pick the next free one.
port_busy() {
  if command -v lsof >/dev/null 2>&1; then lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; fi
}
if ! docker compose ps web --format '{{.State}}' 2>/dev/null | grep -q running; then
  PORT=$(grep '^HTTP_PORT=' .env | cut -d= -f2)
  if [[ "$PORT" != "80" ]] && port_busy "$PORT"; then
    NEW=$PORT
    while port_busy "$NEW"; do NEW=$((NEW + 1)); done
    echo "Port $PORT is already in use on this computer; using $NEW instead."
    sed -i.bak "s/^HTTP_PORT=.*/HTTP_PORT=$NEW/; s#^APP_URL=http://localhost:.*#APP_URL=http://localhost:$NEW#; s#^LIVEKIT_URL=ws://localhost:[0-9]*/#LIVEKIT_URL=ws://localhost:$NEW/#" .env
    HPORT=$(grep '^HTTPS_PORT=' .env | cut -d= -f2)
    if port_busy "$HPORT"; then
      NH=$HPORT; while port_busy "$NH"; do NH=$((NH + 1)); done
      sed -i.bak "s/^HTTPS_PORT=.*/HTTPS_PORT=$NH/" .env
    fi
    rm -f .env.bak
  fi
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
echo "To manage the whole server (keys, workspaces, accounts): ./scripts/make-platform-admin.sh <your email>, then open $URL/platform"
grep -q '^COMPOSE_PROFILES=mail' .env && echo "Emails (invites, password resets) arrive at: http://localhost:8025"
grep -q '^LIVEKIT_USE_EXTERNAL_IP=true' .env && echo "Huddles: open 7881/tcp and 50000-50100/udp in your firewall (DEPLOY.md → Huddles)."
echo "Optional demo data: ./scripts/seed-demo.sh"
