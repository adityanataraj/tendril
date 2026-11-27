# syntax=docker/dockerfile:1
# One Dockerfile, two images:
#   docker build --target api -t tendril-api .   (API server and background worker)
#   docker build --target web -t tendril-web .   (Next.js web app)

FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/sdk/package.json packages/sdk/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @tendril/api build \
 && pnpm --filter @tendril/web build \
 && pnpm --filter @tendril/api deploy --prod --legacy /out/api \
 && cp -r apps/api/dist /out/api/dist \
 && cp -r packages/db/migrations /out/migrations

# ---------- API + worker ----------
FROM node:22-slim AS api
ENV NODE_ENV=production MIGRATIONS_DIR=/app/migrations PORT=4000
WORKDIR /app/api
COPY --from=build --chown=node:node /out/api ./
COPY --from=build --chown=node:node /out/migrations /app/migrations
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:4000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Use `node dist/worker.js` for the worker, `node dist/seed.js` to load demo data.
CMD ["node", "dist/server.js"]

# ---------- Web ----------
FROM node:22-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
