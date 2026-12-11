# syntax=docker/dockerfile:1

# ---- build: compile the UI and server once, on the runner's native platform ----
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Release builds pass VERSION; local builds fall back to package.json.
ARG VERSION=""
RUN STREAMFORGE_VERSION="${VERSION}" npm run build

# ---- tmdbkey: the built-in TMDB key, from a build secret ----
# Release builds pass it as a secret (never a build arg, so it isn't recorded in
# the image's build history). Secrets don't change Docker's cache key, so builds
# skip the cache for this stage (--no-cache-filter tmdbkey). No secret: no key,
# and admins add their own in Settings.
FROM --platform=$BUILDPLATFORM node:26-alpine AS tmdbkey
RUN --mount=type=secret,id=tmdb_key,required=false \
    mkdir -p /out && if [ -s /run/secrets/tmdb_key ]; then install -m 0444 /run/secrets/tmdb_key /out/tmdb.key; fi

# ---- deps: production dependencies for the target platform ----
FROM node:26-trixie-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

# ---- runtime ----
# Debian rather than Alpine: the NVIDIA Container Toolkit mounts the host's
# nvidia-smi, which needs glibc. GPU metrics read it, sysfs (AMD) and
# intel_gpu_top (Intel), which gets CAP_PERFMON as a file capability so it can
# run as the unprivileged PUID user when the container is given that capability.
FROM node:26-trixie-slim
ARG VERSION=""
ARG TARGETARCH
RUN apt-get update \
 && apt-get install -y --no-install-recommends wget pciutils \
 && if [ "$TARGETARCH" = "amd64" ]; then \
      apt-get install -y --no-install-recommends intel-gpu-tools libcap2-bin \
      && setcap cap_perfmon+ep "$(command -v intel_gpu_top)" \
      && apt-get purge -y libcap2-bin; \
    fi \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=4000 \
    DATA_DIR=/data \
    STREAMFORGE_VERSION=${VERSION} \
    NVIDIA_DRIVER_CAPABILITIES=utility
WORKDIR /app
# Settings saved from the UI live in a SQLite database here — mount a volume.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=tmdbkey /out/ ./dist-server/
COPY package.json LICENSE ./
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/streamforge-entrypoint
LABEL org.opencontainers.image.title="StreamForge" \
      org.opencontainers.image.description="A unified control centre for your Jellyfin media server ecosystem" \
      org.opencontainers.image.licenses="GPL-2.0-only" \
      org.opencontainers.image.version="${VERSION}"
# Starts as root only to hand /data to PUID:PGID (default 1000:1000, the node
# user; 99:100 on Unraid), then runs StreamForge as that user. A container
# started with --user skips that and runs as the given user.
ENV PUID=1000 \
    PGID=1000
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
ENTRYPOINT ["streamforge-entrypoint"]
# Silences node:sqlite's ExperimentalWarning on Node versions that still emit it.
CMD ["node", "--disable-warning=ExperimentalWarning", "dist-server/index.js"]
