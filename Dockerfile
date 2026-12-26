FROM oven/bun:1.3.10 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY client ./client
COPY server ./server
COPY drizzle ./drizzle
RUN --network=none bun test --timeout 15000 server/test
RUN bun run build:client && bun run typecheck

FROM node:22-bookworm-slim AS codex-install
RUN npm install --prefix /opt/codex --no-audit --no-fund @openai/codex@0.174.0

FROM oven/bun:1.3.10-slim AS codex-bridge
ENV CODEX_HOME=/var/lib/codex
ENV PATH=/opt/codex/node_modules/.bin:$PATH
COPY --from=codex-install /usr/local/bin/node /usr/local/bin/node
COPY --from=codex-install /opt/codex /opt/codex
RUN install -d -m 700 -o bun -g bun /var/lib/codex
COPY server/codex-bridge.ts /app/codex-bridge.ts
USER bun
CMD ["bun", "/app/codex-bridge.ts"]

FROM oven/bun:1.3.10-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/app/data/app.db
RUN mkdir -p /app/data && chown bun:bun /app/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/server/src ./server/src
COPY drizzle ./drizzle
USER bun
EXPOSE 3000
CMD ["bun", "server/src/serve.ts"]
