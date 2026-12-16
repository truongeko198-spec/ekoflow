# EkoFlow Production Multi-Stage Dockerfile (Node 24 + SQLite FTS5 + React/Vite)
FROM node:24-bookworm-slim AS client-builder
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3840 \
    EKOFLOW_DATA_ROOT=/data \
    EKOFLOW_CLIENT_DIST=/app/client/dist

RUN mkdir -p /data/data /data/uploads /data/cloud-store /data/backups \
 && chown -R node:node /app /data

COPY server/package*.json ./server/
RUN cd /app/server && npm ci --omit=dev --no-audit --no-fund

COPY server/ ./server/
COPY --from=client-builder /app/client/dist ./client/dist

USER node
EXPOSE 3840

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3840) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/index.mjs"]
