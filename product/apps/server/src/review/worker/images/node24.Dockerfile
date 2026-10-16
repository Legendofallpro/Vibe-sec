FROM node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2 AS guard-builder

RUN apt-get update \
    && apt-get install --yes --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY restrict.c /build/restrict.c
RUN gcc -std=c11 -O2 -Wall -Wextra -Werror /build/restrict.c -o /build/restrict \
    && gcc --version > /build/guard-build-info.txt \
    && dpkg-query -W gcc libc6-dev linux-libc-dev >> /build/guard-build-info.txt

FROM node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2

LABEL t3.review.base="node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2"
LABEL t3.review.vitest="4.0.18"
LABEL t3.review.guard="landlock-pre-node-v1"

RUN npm install --global --ignore-scripts --no-audit --no-fund pnpm@11.10.0 \
    && npm install --prefix /opt/review --ignore-scripts --no-audit --no-fund vitest@4.0.18 \
    && mkdir -p /job /output/private /output/work \
    && chown 1000:1000 /job /output /output/private /output/work

RUN touch /opt/review/npm-user.conf /opt/review/npm-global.conf \
    && chmod 444 /opt/review/npm-user.conf /opt/review/npm-global.conf

COPY run.mjs /opt/review/run.mjs

COPY vitest.config.mjs /opt/review/vitest.config.mjs

COPY reporter.mjs /opt/review/reporter.mjs

COPY --from=guard-builder /build/restrict /opt/review/restrict
COPY --from=guard-builder /build/guard-build-info.txt /opt/review/guard-build-info.txt
COPY restrict.mjs /opt/review/restrict.mjs

USER 1000:1000
WORKDIR /job
