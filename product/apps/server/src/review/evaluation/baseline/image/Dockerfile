# Baseline agent image for evaluation comparisons. An evaluator tool, not part of the product.
# Built with network access. At run time the agent container sits on an internal network whose
# only way out is proxy.ts, which forwards to api.anthropic.com:443 alone.
FROM node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2

RUN apt-get update \
    && apt-get install --yes --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY image/package.json image/package-lock.json /opt/baseline/
RUN npm ci --prefix /opt/baseline --ignore-scripts --no-audit --no-fund
COPY proxy.ts /opt/baseline/proxy.ts

ENV PATH=/opt/baseline/node_modules/.bin:$PATH
USER 1000:1000
WORKDIR /workspace
