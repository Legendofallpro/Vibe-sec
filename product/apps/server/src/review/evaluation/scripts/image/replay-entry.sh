#!/bin/sh
# Runs one prepared scenario tree, mounted read-only at /case, in a writable copy.
# Prints one JSON line: the Vitest exit code and its JSON report (null when none was written).
set -u
if ! cp -R /case/. /work/run; then
  printf '{"exitCode":null,"report":null}\n'
  exit 0
fi
cd /work/run || exit 0
node /opt/eval/node_modules/vitest/vitest.mjs run \
  --config /opt/eval/replay-vitest.config.mjs --root /work/run > /work/vitest.log 2>&1
code=$?
tail -c 4000 /work/vitest.log >&2
printf '{"exitCode":%s,"report":' "$code"
if [ -s /work/result.json ]; then cat /work/result.json; else printf 'null'; fi
printf '}\n'
