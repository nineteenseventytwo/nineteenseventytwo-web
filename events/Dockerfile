# The gig judge (events/src/judge.mjs), for the weekly CronJob in the
# platform repo's apps/gigs/. One file and Node: judge.mjs has no
# dependencies, so there is no npm install and no node_modules here.
#
# Same base digest as eightbitsaxlounge's overlay image, so the estate's
# weekly vulnerability scan already covers it. Pinned by digest, not tag.
FROM node:26-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072

# Debian's security fixes reach trixie-security before the upstream image is
# rebuilt. judge-image.yml builds on a fresh runner with no layer cache, so
# every build picks up what has been fixed since; IMAGE_VERSION is in the RUN
# text so a version bump re-runs it under any cache too.
ARG IMAGE_VERSION=dev
RUN echo "image ${IMAGE_VERSION}" \
 && apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/*

# Nothing here runs npm; npm's bundled dependencies are the image's usual
# source of fixable highs, so it goes.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# A uid above the host range (CKV_K8S_40), matching the CronJob's runAsUser.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin judge

WORKDIR /app
COPY src/judge.mjs src/s3put.mjs src/enrich.mjs src/opnsense.mjs ./
USER 10001

ENTRYPOINT ["node", "/app/judge.mjs"]
