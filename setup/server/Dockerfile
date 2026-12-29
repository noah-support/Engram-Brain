# One image for the web server, the background work and the server commands.
FROM node:24-trixie-slim AS build
WORKDIR /engram
RUN npm install -g pnpm@8.15.7
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/portal/package.json apps/portal/
COPY packages packages
COPY connectors connectors
RUN pnpm install --frozen-lockfile
COPY apps apps
RUN pnpm --filter @mineness/portal build

FROM node:24-trixie-slim AS runtime
WORKDIR /engram
RUN npm install -g pnpm@8.15.7
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server apps/server
# Invented messages, for the command that practises with them.
COPY tests/sets/reading.jsonl tests/sets/
COPY packages packages
COPY connectors connectors
RUN pnpm install --frozen-lockfile --prod --filter '@mineness/server...'

FROM node:24-trixie-slim
ENV NODE_ENV=production
WORKDIR /engram
COPY --from=runtime /engram ./
COPY --from=build /engram/apps/portal/dist apps/portal/dist
ARG VERSION=0.1.0-dev
ENV ENGRAM_VERSION=$VERSION
USER node
CMD ["node", "apps/server/src/web.ts"]
