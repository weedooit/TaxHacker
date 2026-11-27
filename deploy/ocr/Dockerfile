ARG NODE_IMAGE=node:23-slim@sha256:86191b94d2a163be41f3dc7fe5e5fcaca8ba2f1be7275d98a06343483c17414a
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci --no-audit --no-fund && npx --no-install prisma generate
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS=--max-old-space-size=3072
RUN node --experimental-strip-types --test ai/ocr-invoice-totals.test.ts && npm run build

FROM ${NODE_IMAGE} AS target-deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci --no-audit --no-fund && npx --no-install prisma generate

FROM ${NODE_IMAGE}
ENV PORT=7331 NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ghostscript graphicsmagick openssl libwebp-dev postgresql-client && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=target-deps /app/node_modules ./node_modules
COPY --from=build /app/package*.json ./
COPY --from=target-deps /app/prisma ./prisma
COPY --from=build /app/.next ./.next
COPY --from=build /app/LICENSE /app/LICENSE
COPY --from=build /app/public ./public
COPY --from=build /app/app ./app
COPY --from=build /app/next.config.ts ./
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/
RUN mkdir -p /app/data /app/upload
EXPOSE 7331
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["npm", "start"]
