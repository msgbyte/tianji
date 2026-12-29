# tianji reporter
FROM golang:1.26.12-bookworm AS reporter
ENV PATH="/usr/local/go/bin:${PATH}"
WORKDIR /app

COPY ./reporter/ ./reporter/

RUN cd reporter && CGO_ENABLED=0 GOOS=linux go build -a -ldflags '-s -w -extldflags "-static"' -o tianji-reporter .

# Base ------------------------------
# Pin below Alpine 3.24 until Docker Hub static scans handle it reliably.
FROM node:22.23-alpine3.23 AS base

RUN npm install -g pnpm@10.27.0

# For native modules and Prisma
RUN apk add --update --no-cache python3 g++ make openssl

# Tianji frontend ------------------------------
FROM base AS static
WORKDIR /app/tianji

# use with --build-arg VERSION=xxxx
ARG VERSION

COPY . .

RUN pnpm install --filter @tianji/client... --config.dedupe-peer-dependents=false --frozen-lockfile

ENV VITE_VERSION=$VERSION
ENV NODE_OPTIONS="--max-old-space-size=4096"

RUN pnpm build:static

# Tianji server build ------------------------------
FROM base AS build
WORKDIR /app/tianji

COPY . .

RUN pnpm install --filter @tianji/server... --config.dedupe-peer-dependents=false --config.supportedArchitectures.libc=musl --frozen-lockfile

RUN mkdir -p ./src/server/public
COPY --from=static /app/tianji/geo /app/tianji/geo
COPY --from=static /app/tianji/src/server/public /app/tianji/src/server/public

RUN pnpm build:server

RUN rm -rf ./src/client ./website ./reporter
RUN CI=true pnpm prune --prod --config.dedupe-peer-dependents=false
RUN CI=true pnpm install --filter @tianji/server... --prod --offline --ignore-scripts --config.dedupe-peer-dependents=false --config.supportedArchitectures.libc=musl

RUN node ./scripts/prune-docker-runtime.mjs /app/tianji /app/runtime

# Tianji server ------------------------------
# Minimal Alpine runtime: copy only the Node binary (no npm/yarn/headers) and pruned runtime artifacts.
FROM alpine:3.23 AS app
WORKDIR /app/tianji

COPY --from=base /usr/local/bin/node /usr/local/bin/node

# For Node.js, Prisma, apprise (without .pyc cache bloat) and node user parity
RUN addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /bin/sh -D node \
    && ln -s /usr/local/bin/node /usr/local/bin/nodejs \
    && apk upgrade --no-cache \
    && apk add --no-cache \
      ca-certificates \
      libstdc++ \
      openssl \
      python3 \
      !python3-pyc \
      !python3-pycache-pyc0 \
    && apk add --no-cache --virtual .pip py3-pip \
    && pip install --no-cache-dir --no-compile apprise cryptography --break-system-packages \
    && apk del .pip \
    && find /usr/lib/python3* -type d -name "__pycache__" -prune -exec rm -rf {} + \
    && rm -rf /usr/lib/python3*/ensurepip \
      /usr/lib/python3*/lib2to3 \
      /usr/lib/python3*/turtledemo \
      /usr/lib/python3*/pydoc_data \
      /usr/lib/python3*/idlelib

COPY --from=build /app/runtime /app/tianji
COPY --from=reporter /app/reporter/tianji-reporter /usr/local/bin/tianji-reporter

# Bound Rust/Tokio and libuv worker threads inside cgroup-constrained containers
# so high-core hosts do not spawn hundreds of competing threads per pod.
ENV TOKIO_WORKER_THREADS=4
ENV UV_THREADPOOL_SIZE=4

EXPOSE 12345

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget -qO- http://localhost:12345/health?db > /dev/null || exit 1

CMD ["sh", "./scripts/start-tianji-container.sh"]
