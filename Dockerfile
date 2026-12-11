# syntax=docker/dockerfile:1
# The bot's image (OpenSpec bot-image; container-deploy D5): the commit's tracked files, the dependencies of
# its lockfile, Node 24 and the host tools the code starts — git, the OpenSSH client, the Docker CLI, age
# and gitleaks. Nothing of any installation: no user, path, address or key of a box; those are the compose
# file's (infra/deploy/compose.yaml). It runs under whatever uid the runtime gives it, with or without a
# passwd entry (only the SSH transport needs one), and writes only under AVEN_DIR and HOME.
#
# Built by .github/workflows/image.yml for linux/amd64 and linux/arm64 from `git archive <commit>`, so even
# a local build sees tracked files only:
#   git archive HEAD | docker build -t coach-aven:dev -
#   docker run --rm coach-aven:dev --help
#
# The base is pinned by digest (Dependabot bumps it, .github/dependabot.yml). Debian rather than Alpine:
# sharp and esbuild publish glibc binaries per platform, and `npm ci` picks the right ones at build time.
FROM docker:29-cli@sha256:34507eb5069d8be82c95dd3b6987d4250fd5fee49b82e2509b7d7a7030740d6d AS docker-cli
FROM zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f AS gitleaks

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54

# The host tools the code calls (design Context): git for the memory journals, the mirror job and the
# local-activity source; ssh for a remote sandbox host; age for the sources vault; the Docker CLI for
# sandboxes on the box's own Docker (SANDBOX_HOST=local); gitleaks for `orch sources audit`.
# Static binaries come from their official images, nothing from `curl | sh`.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git openssh-client age \
 && rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=gitleaks /usr/bin/gitleaks /usr/local/bin/gitleaks

# `aven` on the PATH (OpenSpec node-login, D1): the CLI under its second name, for `docker compose exec bot aven <verb>`.
# The program is named after the file it runs as (src/avencli.ts `programName`), so node runs a link named `aven` to
# src/cli.ts; node resolves the link for its imports and keeps the name. tsx by absolute path, as in the entrypoint.
RUN mkdir -p /usr/local/lib/coach-aven \
 && ln -s /app/src/cli.ts /usr/local/lib/coach-aven/aven \
 && printf '#!/bin/sh\nexec node --import /app/node_modules/tsx/dist/loader.mjs /usr/local/lib/coach-aven/aven "$@"\n' > /usr/local/bin/aven \
 && chmod 755 /usr/local/bin/aven

WORKDIR /app

# The dependency layer depends on the base image and these two files only: when the lockfile has not
# changed, it is the very same layer as in the previous image, and a box pulls only the code below.
# Dev dependencies included on purpose: tsx is the runtime loader, as in the systemd unit.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# The commit's tracked files (the build context is `git archive`; .dockerignore covers a working tree).
COPY . .

# After npm ci, or it would skip the dev dependencies. config.ts reads it for the error tracker's environment.
ENV NODE_ENV=production

LABEL org.opencontainers.image.title="coach-aven" \
      org.opencontainers.image.description="CoachAven — a chat coding agent driving per-project Claude Code sandboxes" \
      org.opencontainers.image.licenses="Apache-2.0"

# Unprivileged by default (the base image's `node`, uid 1000), so a bare `docker run` is not root. The compose
# file replaces it with the deployer's uid (container-deploy D3); a quickstart with any uid works too.
USER node

# The CLI, from any working directory: tsx by absolute path (`--import tsx` would resolve against the working
# directory, which is the installation directory here), in exec form so the container's SIGTERM reaches node.
ENTRYPOINT ["node", "--import", "/app/node_modules/tsx/dist/loader.mjs", "/app/src/cli.ts"]
