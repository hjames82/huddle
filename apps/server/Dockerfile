# Build from the monorepo root: docker build -f apps/server/Dockerfile .
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN pnpm install --filter @huddle/server... --frozen-lockfile
ENV NODE_ENV=production PORT=4000 UPLOAD_DIR=/data/uploads
VOLUME /data
EXPOSE 4000
CMD ["pnpm", "--filter", "@huddle/server", "start"]
