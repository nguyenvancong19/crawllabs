# Browser host (ADR 0011): stock Chromium per browser profile on its own virtual display, VNC for the
# person who logs in, CDP for workers. No fingerprinting or anti-detect tooling (ADR 0012).
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium xvfb x11vnc tini ca-certificates \
      fonts-noto-cjk fonts-noto-color-emoji fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

# Managed policy: the person at the VNC screen browses only the web — no file://, chrome://, local or
# internal addresses, no downloads (would expose other profiles' cookies or the host token).
COPY deploy/browser-host/chromium-policy.json /etc/chromium/policies/managed/sourcing.json

RUN corepack enable && corepack prepare pnpm@11.25.0 --activate

WORKDIR /app
COPY . .
RUN pnpm install --filter @sourcinghub/browser-host --frozen-lockfile \
 && pnpm store prune

# Non-root, own home for Chromium's caches; profiles live on a volume.
RUN useradd --create-home --uid 10001 browser \
 && mkdir -p /profiles /tmp/.X11-unix \
 && chown browser:browser /profiles \
 && chmod 1777 /tmp/.X11-unix
USER browser
ENV PROFILES_DIR=/profiles HOME=/home/browser

WORKDIR /app/apps/browser-host
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8788/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--import", "tsx", "src/main.ts"]
