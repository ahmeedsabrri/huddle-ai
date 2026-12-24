# ── deps: mediasoup ships a C++ worker; prebuilt binaries are downloaded when available,
#    otherwise it is compiled, so the build stage has python3, pip and a C++ toolchain.
FROM node:22-bookworm AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ── dev: tsx watch, src mounted by docker-compose.dev.yml ─────────────
FROM node:22-bookworm-slim AS dev
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 4000
CMD ["npm", "run", "dev"]

# ── build: compile TypeScript ─────────────────────────────────────────
FROM deps AS build
COPY . .
RUN npm run build && npm prune --omit=dev

# ── runner ────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
