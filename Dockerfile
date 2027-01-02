# syntax=docker/dockerfile:1
# pdc-monitor image for the Raspberry Pi (linux/arm64). Built by CI and published on GHCR.

# --- build: dashboard and voice bundles (need the dev dependencies) ---------------------------------
FROM node:24-slim AS build
# The dashboard is its own package (Svelte, esbuild): only its built files go into the image.
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web ./
RUN npm run build
# The bridge for the voice assistants, one file with its library in it (voice/build.mjs).
WORKDIR /app/voice
COPY voice/package.json voice/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY voice ./
RUN npm run build

# --- runtime: Node runs the TypeScript sources directly (type stripping), no build step ---
FROM node:24-slim
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    TZ=Europe/Rome \
    APP_VERSION=${APP_VERSION} \
    HTTP_PORT=3000 \
    DB_PATH=/data/pdc-monitor.db
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY catalog.ts ./
COPY src ./src
COPY --from=build /app/web/dist ./web/dist
# Run by a container of its own (deploy/compose.yml, voice).
COPY --from=build /app/voice/dist/ ./voice/
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME ["/data"]
# Liveness only (not the bus): an unplugged stick must not mark the container unhealthy.
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
