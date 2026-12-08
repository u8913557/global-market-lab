FROM oven/bun:1.3.10 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY client ./client
COPY server ./server
RUN bun run build:client && bun run typecheck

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
