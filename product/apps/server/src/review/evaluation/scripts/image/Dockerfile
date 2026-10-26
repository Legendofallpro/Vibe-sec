# Replay image for evaluation-case qualification. This is an evaluator tool, not the product
# worker. It is built with network access; every replay runs with --network none.
FROM node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2

COPY package.json package-lock.json /opt/eval/
RUN npm ci --prefix /opt/eval --ignore-scripts --no-audit --no-fund \
    && mkdir -p /work \
    && chown 1000:1000 /work

COPY replay-vitest.config.mjs replay-entry.sh /opt/eval/

USER 1000:1000
WORKDIR /work
ENTRYPOINT ["/bin/sh", "/opt/eval/replay-entry.sh"]
