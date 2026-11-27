# One image build, one target per service. Every target starts from the same
# built workspace, so compose builds the code once and the targets differ only
# in what they run.
# ponytail: the targets keep dev dependencies. Prune with `pnpm deploy --prod`
# per app when image size starts to matter.

FROM node:22-slim AS build
# Prisma's migration engine links against OpenSSL, which the slim image leaves out.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
# corepack ships with Node 22 and installs the pnpm version pinned in package.json.
RUN corepack enable
WORKDIR /app

# Lockfile first: `pnpm fetch` downloads every package using only the lockfile,
# so this layer is reused until a dependency changes, whatever the source does.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

COPY . .
RUN pnpm install --offline --frozen-lockfile
RUN pnpm turbo run build

# Runs once per `compose up`: apply migrations, then seed. Both are safe to repeat.
FROM build AS migrate
WORKDIR /app/packages/db
USER node
# The prisma binary directly, not through pnpm: corepack keeps pnpm in root's
# cache, and this container runs as the unprivileged `node` user.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && ./node_modules/.bin/prisma db seed"]

FROM build AS api
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
