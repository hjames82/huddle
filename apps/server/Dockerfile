# API + realtime server. Build from the huddle/ folder:
#   docker build -f apps/server/Dockerfile .
FROM node:22-slim
WORKDIR /app
RUN corepack enable
# Workspace manifests first, so dependency installs are cached between code changes.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile --filter "@huddle/server..."
COPY packages/shared packages/shared
COPY apps/server apps/server

RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
ENV NODE_ENV=production PORT=4000 UPLOAD_DIR=/data/uploads
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Applies database migrations, then starts serving.
CMD ["node_modules/.bin/tsx", "apps/server/src/index.ts"]
