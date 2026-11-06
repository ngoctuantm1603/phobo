# syntax=docker/dockerfile:1.7

FROM node:24-alpine AS build-base
WORKDIR /workspace

RUN apk add --no-cache g++ make openssl python3

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/meta-adapter/package.json packages/meta-adapter/package.json
COPY packages/permissions/package.json packages/permissions/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/storage/package.json packages/storage/package.json

RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
  && npm cache clean --force \
  && pnpm install --frozen-lockfile

FROM build-base AS build
ARG PHOBO_VERSION=dev
ENV PHOBO_VERSION=${PHOBO_VERSION}

COPY . .

RUN pnpm db:generate \
  && pnpm build \
  && pnpm --filter @phobo/api deploy --legacy --prod /out/api \
  && pnpm --filter @phobo/worker deploy --legacy --prod /out/worker \
  && generated_client="$(find /workspace/node_modules/.pnpm -type d -path '*/node_modules/.prisma/client' -print -quit)" \
  && test -n "$generated_client" \
  && for out in /out/api /out/worker; do \
       prisma_pkg="$(find "$out/node_modules/.pnpm" -maxdepth 1 -type d -name '@prisma+client@*' -print -quit)"; \
       test -n "$prisma_pkg"; \
       mkdir -p "$prisma_pkg/node_modules/.prisma"; \
       cp -a "$generated_client" "$prisma_pkg/node_modules/.prisma/"; \
     done \
  && find /out/api/node_modules/.pnpm /out/worker/node_modules/.pnpm -type f \( \
       -path '*/node_modules/@prisma/engines/libquery_engine-*' -o \
       -path '*/node_modules/@prisma/engines/query_engine-*' \
     \) -delete \
  && find /out/api/dist /out/worker/dist -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.cts' -o -name '*.map' \) -delete \
  && find /out/api/node_modules/@phobo /out/worker/node_modules/@phobo -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.cts' -o -name '*.map' \) -delete \
  && find /out/api/node_modules /out/worker/node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete \
  && find /workspace/apps/web/dist -type f -name '*.map' -delete

FROM node:24-alpine AS api
ARG PHOBO_VERSION=dev
ENV NODE_ENV=production \
    PHOBO_VERSION=${PHOBO_VERSION}
LABEL org.opencontainers.image.revision=${PHOBO_VERSION}
WORKDIR /app

COPY --from=build-base /usr/local/lib/node_modules/pnpm/ /usr/local/lib/node_modules/pnpm/
RUN apk add --no-cache openssl tini \
  && ln -s /usr/local/lib/node_modules/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm \
  && addgroup -S -g 10001 phobo \
  && adduser -S -D -H -u 10001 -G phobo phobo

COPY --from=build --chown=phobo:phobo /out/api/ ./
COPY --from=build --chown=phobo:phobo /workspace/packages/database/prisma/ ./prisma/

RUN prisma_cli="$(find /app/node_modules/.pnpm -type f -path '*/node_modules/prisma/build/index.js' -print -quit)" \
  && test -n "$prisma_cli" \
  && chmod +x "$prisma_cli" \
  && ln -s "$prisma_cli" /usr/local/bin/prisma \
  && prisma --version >/dev/null \
  && node -e "const fs=require('node:fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));p.scripts={...(p.scripts||{}),'db:migrate':'prisma migrate deploy --schema /app/prisma/schema.prisma','db:seed':'node node_modules/@phobo/database/dist/seed.js'};fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\\n')" \
  && chown phobo:phobo package.json

USER phobo
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const p=process.env.API_PORT||'3000';fetch('http://127.0.0.1:'+p+'/api/v1/admin/health').then(r=>process.exit(r.status===200||r.status===401?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]

FROM node:24-alpine AS worker
ARG PHOBO_VERSION=dev
ENV NODE_ENV=production \
    PHOBO_VERSION=${PHOBO_VERSION} \
    FFPROBE_PATH=/usr/bin/ffprobe
LABEL org.opencontainers.image.revision=${PHOBO_VERSION}
WORKDIR /app

RUN apk add --no-cache ffmpeg openssl tini \
  && addgroup -S -g 10001 phobo \
  && adduser -S -D -H -u 10001 -G phobo phobo

COPY --from=build --chown=phobo:phobo /out/worker/ ./

USER phobo
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]

FROM caddy:2-alpine AS web
ARG PHOBO_VERSION=dev
LABEL org.opencontainers.image.revision=${PHOBO_VERSION}
WORKDIR /srv

COPY --from=build --chown=1000:1000 /workspace/apps/web/dist/ /srv/
COPY --chown=1000:1000 infra/caddy/web.Caddyfile /etc/caddy/Caddyfile

ENV XDG_CONFIG_HOME=/tmp/caddy-config \
    XDG_DATA_HOME=/tmp/caddy-data
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
