# syntax=docker/dockerfile:1
# Image de production de Lumière : API + interface compilée + ffmpeg + Chromium (lecteurs
# des sites de streaming écrits en JavaScript) + qBittorrent (torrents c411).

# --- 1. Compilation (interface Vite + bundle du serveur) ------------------------
FROM node:22-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY tools/demo-source/package.json tools/demo-source/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# --- 2. Dépendances de production du serveur uniquement -------------------------
FROM node:22-trixie-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY tools/demo-source/package.json tools/demo-source/
RUN npm ci --omit=dev --workspace @lumiere/server --no-audit --no-fund

# --- 3. ffmpeg récent (build statique) -----------------------------------------
# Celui de Debian (7.1) ne sait pas se positionner dans un flux HLS à segments fMP4 : il lit
# tout depuis le début avant d'atteindre l'instant demandé (reprise, avance rapide).
FROM debian:trixie-slim AS ffmpeg
ARG TARGETARCH
ARG FFMPEG_BRANCH=9.1
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
  && rm -rf /var/lib/apt/lists/*
RUN arch=$([ "$TARGETARCH" = "arm64" ] && echo linuxarm64 || echo linux64) \
  && curl -fsSL -o /tmp/ffmpeg.tar.xz \
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n${FFMPEG_BRANCH}-latest-${arch}-gpl-${FFMPEG_BRANCH}.tar.xz" \
  && mkdir /opt/ffmpeg \
  && tar -xJf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=2 --wildcards '*/bin/ffmpeg' '*/bin/ffprobe' \
  && /opt/ffmpeg/ffmpeg -hide_banner -version | head -1

# --- 4. Exécution ---------------------------------------------------------------
FROM node:22-trixie-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tini chromium fonts-liberation qbittorrent-nox \
  && rm -rf /var/lib/apt/lists/*
COPY --from=ffmpeg /opt/ffmpeg/ffmpeg /opt/ffmpeg/ffprobe /usr/local/bin/
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8484 \
    DATA_DIR=/data \
    MEDIA_DIR=/media \
    WEB_DIST_DIR=/app/apps/web/dist \
    LOG_PRETTY=false \
    CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
RUN mkdir -p /data /media && chown -R node:node /data /media
USER node
VOLUME ["/data", "/media"]
# 8484 : interface ; 6881 : pairs BitTorrent (qBittorrent lancé par Lumière, partage du ratio).
EXPOSE 8484 6881 6881/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8484) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/dist/main.js"]
