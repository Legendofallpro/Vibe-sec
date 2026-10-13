FROM node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2

LABEL t3.review.base="node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2"
LABEL t3.review.vitest="4.0.18"

RUN npm install --global --ignore-scripts --no-audit --no-fund pnpm@11.10.0 \
    && npm install --prefix /opt/review --ignore-scripts --no-audit --no-fund vitest@4.0.18 \
    && mkdir -p /job /output \
    && chown 1000:1000 /job /output

RUN touch /opt/review/npm-user.conf /opt/review/npm-global.conf \
    && chmod 444 /opt/review/npm-user.conf /opt/review/npm-global.conf

COPY run.mjs /opt/review/run.mjs

COPY vitest.config.mjs /opt/review/vitest.config.mjs

COPY reporter.mjs /opt/review/reporter.mjs

USER 1000:1000
WORKDIR /job
