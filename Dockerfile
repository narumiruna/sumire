# syntax=docker/dockerfile:1

FROM node:26.15.1-bookworm-slim AS download-tools

ARG TARGETARCH
RUN rm -f /etc/apt/apt.conf.d/docker-clean
RUN --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl zstd

# Match the libcurl release pinned by impers 0.1.6; verify each platform's archive.
FROM download-tools AS curl-impersonate
RUN --mount=type=bind,source=scripts/install-curl-impersonate.sh,target=/tmp/install-curl-impersonate.sh \
    sh /tmp/install-curl-impersonate.sh

FROM download-tools AS lean
RUN --mount=type=bind,source=scripts/install-lean.sh,target=/tmp/install-lean.sh \
    sh /tmp/install-lean.sh

# /workdir is a volume. Keep elan outside it, including for shells with a filtered environment.
RUN mkdir /lean-bin && for tool in /opt/elan/bin/*; do \
      printf '#!/bin/sh\nELAN_HOME=/opt/elan exec %s "$@"\n' "$tool" > "/lean-bin/${tool##*/}"; \
    done && chmod 0755 /lean-bin/*

# Keep a compressed copy inside the disposable VM instead of mounting host files.
FROM lean AS lean-guest
RUN --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends squashfs-tools
RUN --mount=type=bind,source=packages/pi-gondolin/resources/package-lean.sh,target=/tmp/package-lean.sh \
    sh /tmp/package-lean.sh

FROM node:26.15.1-bookworm-slim AS dependencies

WORKDIR /build

COPY package.json package-lock.json ./
COPY apps/agent-worker/package.json apps/agent-worker/package.json
COPY apps/bot/package.json apps/bot/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/issues/package.json packages/issues/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/runtime-config/package.json packages/runtime-config/package.json
COPY packages/policy/package.json packages/policy/package.json
COPY packages/login/package.json packages/login/package.json
COPY packages/progress/package.json packages/progress/package.json
COPY packages/imagegen/package.json packages/imagegen/package.json
COPY packages/github-notifications/package.json packages/github-notifications/package.json
COPY packages/cheerio-domutils/package.json packages/cheerio-domutils/package.json
COPY packages/url-reader/package.json packages/url-reader/package.json
COPY packages/pi-threejs/package.json packages/pi-threejs/package.json
COPY packages/pi-url-reader/package.json packages/pi-url-reader/package.json
COPY packages/pi-gondolin/package.json packages/pi-gondolin/package.json
COPY packages/pi-polymarket/package.json packages/pi-polymarket/package.json
COPY packages/three-projects/package.json packages/three-projects/package.json
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @narumitw/sumire --workspace @narumitw/sumire-admin --include-workspace-root=false --no-audit --no-fund

# Compile only source/configuration, keeping tests, docs, and skills out of build cache keys.
FROM dependencies AS runtime-config-build

COPY packages/runtime-config/tsconfig*.json packages/runtime-config/
COPY packages/runtime-config/src/ packages/runtime-config/src/
RUN npm run build --workspace @narumitw/sumire-runtime-config

FROM dependencies AS policy-build

COPY packages/policy/tsconfig*.json packages/policy/
COPY packages/policy/src/ packages/policy/src/
RUN npm run build --workspace @narumitw/sumire-policy

FROM dependencies AS contracts-build

COPY --from=policy-build /build/packages/policy/dist /build/packages/policy/dist
COPY packages/contracts/tsconfig*.json packages/contracts/
COPY packages/contracts/src/ packages/contracts/src/
RUN npm --ignore-scripts run build --workspace @narumitw/sumire-contracts

FROM dependencies AS issues-build

COPY packages/issues/tsconfig*.json packages/issues/
COPY packages/issues/src/ packages/issues/src/
RUN npm run build --workspace @narumitw/sumire-issues

FROM dependencies AS progress-build

COPY packages/progress/tsconfig*.json packages/progress/
COPY packages/progress/src/ packages/progress/src/
RUN npm run build --workspace @narumitw/sumire-progress

FROM dependencies AS imagegen-build

COPY packages/imagegen/tsconfig*.json packages/imagegen/
COPY packages/imagegen/src/ packages/imagegen/src/
RUN npm run build --workspace @narumitw/sumire-imagegen

FROM dependencies AS github-notifications-build

COPY packages/github-notifications/tsconfig*.json packages/github-notifications/
COPY packages/github-notifications/src/ packages/github-notifications/src/
RUN npm run build --workspace @narumitw/sumire-github-notifications

FROM dependencies AS pi-gondolin-build

COPY packages/pi-gondolin/tsconfig*.json packages/pi-gondolin/
COPY packages/pi-gondolin/src/ packages/pi-gondolin/src/
RUN npm run build --workspace @narumitw/sumire-pi-gondolin

FROM dependencies AS polymarket-build

COPY packages/pi-polymarket/tsconfig*.json packages/pi-polymarket/
COPY packages/pi-polymarket/src/ packages/pi-polymarket/src/
RUN npm run build --workspace @narumitw/sumire-pi-polymarket

FROM dependencies AS url-reader-build

COPY packages/url-reader/tsconfig*.json packages/url-reader/
COPY packages/url-reader/src/ packages/url-reader/src/
RUN npm run build --workspace @narumitw/sumire-url-reader

FROM dependencies AS pi-threejs-build

COPY packages/pi-threejs/tsconfig*.json packages/pi-threejs/
COPY packages/pi-threejs/src/ packages/pi-threejs/src/
RUN npm run build --workspace @narumitw/sumire-pi-threejs

FROM dependencies AS pi-url-reader-build

COPY --from=url-reader-build /build/packages/url-reader/dist /build/packages/url-reader/dist
COPY packages/pi-url-reader/tsconfig*.json packages/pi-url-reader/
COPY packages/pi-url-reader/src/ packages/pi-url-reader/src/
# Dependencies are already compiled; skip the prebuild hook that recompiles them.
RUN npm --ignore-scripts run build --workspace @narumitw/sumire-pi-url-reader

FROM dependencies AS three-projects-build

COPY packages/three-projects/tsconfig*.json packages/three-projects/
COPY packages/three-projects/src/ packages/three-projects/src/
RUN npm run build --workspace @narumitw/sumire-three-projects

# Share only compiled package outputs between the bot build and production application.
FROM scratch AS compiled-packages

COPY --from=runtime-config-build /build/packages/runtime-config/dist /packages/runtime-config/dist
COPY --from=policy-build /build/packages/policy/dist /packages/policy/dist
COPY --from=contracts-build /build/packages/contracts/dist /packages/contracts/dist
COPY --from=issues-build /build/packages/issues/dist /packages/issues/dist
COPY --from=progress-build /build/packages/progress/dist /packages/progress/dist
COPY --from=imagegen-build /build/packages/imagegen/dist /packages/imagegen/dist
COPY --from=github-notifications-build /build/packages/github-notifications/dist /packages/github-notifications/dist
COPY --from=pi-gondolin-build /build/packages/pi-gondolin/dist /packages/pi-gondolin/dist
COPY --from=polymarket-build /build/packages/pi-polymarket/dist /packages/pi-polymarket/dist
COPY --from=url-reader-build /build/packages/url-reader/dist /packages/url-reader/dist
COPY --from=pi-threejs-build /build/packages/pi-threejs/dist /packages/pi-threejs/dist
COPY --from=pi-url-reader-build /build/packages/pi-url-reader/dist /packages/pi-url-reader/dist
COPY --from=three-projects-build /build/packages/three-projects/dist /packages/three-projects/dist

FROM dependencies AS build

COPY --from=compiled-packages /packages /build/packages
COPY apps/bot/tsconfig*.json apps/bot/
COPY apps/bot/src/ apps/bot/src/
RUN npm --ignore-scripts run build --workspace @narumitw/sumire

FROM dependencies AS admin-build

COPY --from=policy-build /build/packages/policy/dist /build/packages/policy/dist
COPY --from=contracts-build /build/packages/contracts/dist /build/packages/contracts/dist
COPY --from=issues-build /build/packages/issues/dist /build/packages/issues/dist

COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html apps/web/three.html apps/web/
COPY apps/web/src/ apps/web/src/
RUN npm --ignore-scripts run build --workspace @narumitw/sumire-admin

FROM dependencies AS production-dependencies

RUN --mount=type=cache,target=/root/.npm \
    npm prune --omit=dev --workspace @narumitw/sumire --include-workspace-root=false --no-audit --no-fund

# Assemble the same application tree for CI import checks and the final image.
FROM node:26.15.1-bookworm-slim AS runtime-application

WORKDIR /app
ENV NODE_ENV=production

COPY --from=production-dependencies /build/node_modules /app/node_modules
# These directories contain only manifests and workspace-local production dependencies.
COPY --from=production-dependencies /build/apps/bot /app/apps/bot
COPY --from=production-dependencies /build/packages /app/packages
COPY --from=compiled-packages /packages /app/packages
COPY packages/cheerio-domutils/index.js /app/packages/cheerio-domutils/index.js
COPY --from=build /build/apps/bot/dist /app/apps/bot/dist
COPY --from=admin-build /build/apps/web/dist /app/apps/web/dist

# Split out the optional VM packages before copying /app into the shared runtime.
# Keep relative workspace and CLI symlinks intact for the QEMU overlay.
RUN set -eu; \
    for dep in packages/pi-gondolin node_modules/@narumitw/sumire-pi-gondolin \
        node_modules/@earendil-works/gondolin* node_modules/.bin/gondolin*; do \
      mkdir -p "/qemu/$(dirname "$dep")"; mv "$dep" "/qemu/$dep"; \
    done

# Import without VM packages, credentials or network access; do not start the bot.
RUN --network=none node --input-type=module -e "await import('/app/apps/bot/dist/startup.js')"

# Build the guest independently from bot source; no host credentials enter its rootfs.
FROM dependencies AS gondolin-image
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates cpio lz4 e2fsprogs
COPY packages/pi-gondolin/resources/image.json packages/pi-gondolin/resources/init-lean.sh packages/pi-gondolin/resources/
COPY packages/pi-gondolin/resources/rootfs/ packages/pi-gondolin/resources/rootfs/
COPY --from=lean-guest /lean-guest/ packages/pi-gondolin/resources/rootfs/
RUN case "$TARGETARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) exit 1 ;; esac \
    && node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js build \
      --arch "$arch" --config packages/pi-gondolin/resources/image.json --output /gondolin-guest
COPY packages/pi-gondolin/resources/normalize-kernel.mjs packages/pi-gondolin/resources/
RUN node packages/pi-gondolin/resources/normalize-kernel.mjs /gondolin-guest

FROM node:26.15.1-bookworm-slim AS audio-dependencies

ARG TARGETARCH
# Docker's default apt hook deletes downloaded packages, defeating the cache mount.
RUN rm -f /etc/apt/apt.conf.d/docker-clean
RUN --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv
RUN --mount=type=cache,target=/root/.cache/pip \
    python3 -m venv /opt/audio \
    && /opt/audio/bin/pip install --upgrade pip
# YouTube extraction needs EJS scripts and Deno, yt-dlp's default JavaScript runtime.
RUN --mount=type=cache,target=/root/.cache/pip \
    /opt/audio/bin/pip install "yt-dlp[default,deno]==2026.8.19"

FROM dependencies AS browser-download

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Use the npm-ci installation, including its locked browser revisions and headless shell.
RUN node node_modules/playwright/cli.js install chromium

FROM node:26.15.1-bookworm-slim AS runtime-dependencies

ARG TARGETARCH
RUN rm -f /etc/apt/apt.conf.d/docker-clean
RUN --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git gh openssh-client python3 ffmpeg libcurl4 bash

# Resolve OS dependencies with the exact same locked CLI as the browser download.
RUN --mount=type=bind,from=dependencies,source=/build/node_modules,target=/build/node_modules \
    --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    node /build/node_modules/playwright/cli.js install-deps chromium

# Vite must use the Alpine/musl bindings of the versions from the root npm lock.
FROM node:26.15.1-alpine3.24 AS three-build-dependencies
WORKDIR /three-build
COPY package-lock.json /sumire-lock.json
COPY packages/three-projects/resources/build-dependency-lock.mjs /lock.mjs
RUN node /lock.mjs /sumire-lock.json \
    && npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund \
    && node --input-type=module -e "await import('vite'); await import('three')"
COPY packages/three-projects/resources/build.mjs ./

# Chrome Headless Shell is glibc-linked. Install only this locked browser, its
# shared libraries, and playwright-core into the otherwise Alpine render guest.
FROM runtime-dependencies AS three-browser
RUN --mount=type=bind,from=browser-download,source=/ms-playwright,target=/ms-playwright \
    set -eu; \
    c=$(find /ms-playwright -type f -name chrome-headless-shell -print -quit); \
    test -n "$c"; \
    mkdir -p /three-browser/opt/browser; \
    cp -a "$(dirname "$c")/." /three-browser/opt/browser/; \
    for binary in "$c" "$(dirname "$c")"/lib*.so*; do ldd "$binary"; done > /tmp/three-ldd; \
    if grep -q 'not found' /tmp/three-ldd; then exit 1; fi; \
    awk '$2 == "=>" && $3 ~ /^\/(usr\/)?lib\// {print $3} $1 ~ /^\/lib/ {print $1}' /tmp/three-ldd \
      | sort -u | while read -r library; do \
          install -D -m 0755 "$library" "/three-browser$library"; \
        done

FROM gondolin-image AS three-project-images
ARG TARGETARCH
COPY --from=three-build-dependencies /three-build /three-build
COPY --from=three-browser /three-browser /three-browser
COPY --from=dependencies /build/node_modules/playwright-core /three-render/node_modules/playwright-core
COPY packages/three-projects/resources/render.mjs /three-render/
COPY packages/three-projects/resources/*-image.json /three-images/
RUN case "$TARGETARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) exit 1 ;; esac \
    && for role in build render; do \
        node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js build \
          --arch "$arch" --config "/three-images/$role-image.json" --output "/three-guests/$role" \
        && node packages/pi-gondolin/resources/normalize-kernel.mjs "/three-guests/$role" \
        || exit 1; \
      done

# Native previews run outside the bot, with only the locked worker dependencies.
FROM runtime-dependencies AS three-native-worker
WORKDIR /opt/worker
COPY package-lock.json /sumire-lock.json
COPY packages/three-projects/resources/build-dependency-lock.mjs /lock.mjs
RUN --mount=type=cache,target=/root/.npm \
    node /lock.mjs /sumire-lock.json \
    && npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund \
    && node --input-type=module -e "await import('vite'); await import('three')" \
    && command -v unshare \
    && groupadd --system app && useradd --system --gid app --home-dir /tmp app \
    && install -d -m 0700 -o app -g app /run/sumire-three
COPY --from=three-browser /three-browser/opt/browser /opt/browser
COPY --from=dependencies /build/node_modules/playwright-core /opt/worker/node_modules/playwright-core
COPY packages/three-projects/resources/build.mjs packages/three-projects/resources/render.mjs ./
COPY packages/three-projects/package.json /opt/worker/dist/package.json
COPY --from=three-projects-build /build/packages/three-projects/dist /opt/worker/dist
USER app
ENTRYPOINT ["node", "/opt/worker/dist/native-server.js"]

FROM runtime-dependencies AS runtime-base

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV XDG_CACHE_HOME=/app/.cache
ENV IMPER_DOWNLOAD_LIBCURL=0
ENV LIBCURL_PATH=/opt/curl-impersonate/libcurl-impersonate.so

COPY --from=curl-impersonate /opt/curl-impersonate /opt/curl-impersonate

WORKDIR /workdir

RUN groupadd --system app \
    && useradd --system --gid app --home-dir /workdir --shell /usr/sbin/nologin app \
    && mkdir -p /app/.telegramagent /app/.events /app/instructions /app/skills \
      /app/.cache/whisper /app/.cache/transformers /app/.cache/gondolin \
    && chown -R app:app /app /workdir \
    && install -d -m 0755 -o app -g app /var/lib/sumire-three-projects \
    && install -d -m 0700 -o app -g app /run/sumire-three

COPY --from=browser-download --chown=app:app /ms-playwright /ms-playwright
COPY --from=audio-dependencies /opt/audio /opt/audio
COPY --link --from=lean /opt/lean /opt/lean
COPY --from=lean --chown=app:app /opt/elan /opt/elan
COPY --from=lean /lean-bin/ /usr/local/bin/
COPY --from=runtime-application --chown=app:app /app /app

ENV NODE_ENV=production
ENV PATH="/opt/audio/bin:/app/node_modules/.bin:${PATH}"

COPY --chown=app:app packages/pi-url-reader/skills/ /app/packages/pi-url-reader/skills/
COPY --chown=app:app packages/pi-threejs/skills/ /app/packages/pi-threejs/skills/
COPY --chown=app:app instructions/ /app/instructions/
COPY --chown=app:app skills/ /app/skills/
COPY --chown=app:app apps/bot/scripts/ /app/apps/bot/scripts/
COPY --chown=app:app packages/three-projects/scripts/ /app/packages/three-projects/scripts/

# Check startup again in the complete runtime image.
RUN node --input-type=module -e "await import('/app/apps/bot/dist/startup.js')"

ENV HOME=/workdir
USER app
RUN test -r /app/packages/pi-threejs/skills/create-threejs-project/SKILL.md

# Import image generation offline as the runtime user; do not resolve auth or consume quota.
RUN --network=none node --input-type=module -e "const m = await import('/app/packages/imagegen/dist/index.js'); if (typeof m.generateImage !== 'function') process.exit(1)"

# Verify both locked browser binaries and a real offline headless launch as the runtime user.
RUN --network=none node /app/apps/bot/scripts/check-browser.mjs

# Check Chrome fingerprint compatibility offline, using the runtime user's library.
RUN --network=none node /app/apps/bot/scripts/check-curl-impersonate.mjs

# Verify URL diagnostics and installed media tools without external requests or model downloads.
RUN --network=none node /app/apps/bot/scripts/check-url-failures.mjs

# Fail the build if Git, GitHub CLI, or SSH tools are unavailable to the bot user.
RUN --network=none git --version && gh --version && ssh -V && command -v ssh-keygen

# Exercise the default Lean 4 toolchain through both elan and Lake without downloading anything.
RUN --network=none elan --version && lean --version && lake --version \
    && printf 'example : 1 + 1 = 2 := rfl\n' | lake env lean --stdin

# BuildKit skips the QEMU packages and all guest stages for this target.
FROM runtime-base AS runtime-native
ENTRYPOINT ["node", "/app/apps/bot/dist/index.js", "--image-backend=native"]

FROM runtime-base AS runtime-qemu
USER root
ARG TARGETARCH
RUN --mount=type=cache,id=apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && case "$TARGETARCH" in amd64) qemu=qemu-system-x86 ;; arm64) qemu=qemu-system-arm ;; *) exit 1 ;; esac \
    && apt-get install -y --no-install-recommends qemu-utils ipxe-qemu "$qemu"
COPY --from=runtime-application --chown=app:app /qemu /app
COPY --from=gondolin-image /gondolin-guest /opt/gondolin/guest
COPY --from=three-project-images /three-guests /opt/three-projects
USER app
RUN --network=none cd /app && node --input-type=module -e "await import('@narumitw/sumire-pi-gondolin')"
ENTRYPOINT ["node", "/app/apps/bot/dist/index.js", "--image-backend=qemu"]

# Preserve the standalone default and the existing runtime target.
FROM runtime-qemu AS runtime
