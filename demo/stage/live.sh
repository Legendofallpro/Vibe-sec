#!/bin/zsh
# Usage: SCORE_DIR=<dir> zsh demo-stage/live.sh <scenario[:variant]> <n> [...]
# Runs live end-to-end Vibe-sec reviews serially (integration checkout) and files run summaries.
ROOT="${0:A:h:h}"
cd "$ROOT/.worktrees/vibe-sec-int/product" || exit 1
export PATH="$PWD/node_modules/.bin:$ROOT/.worktrees/vibe-sec-m1/.superpowers/sdd/2026-10-09-m1-core-review-plan/tool-runtime/node-24.13.1-recovery-20261017/runtime/bin:$PATH"
O="$ROOT/output"; SC=${SCORE_DIR:-scorecard-adhoc}
mkdir -p "$O/live-runs"
while [ $# -ge 2 ]; do
  spec=$1; n=$2; shift 2
  sc=${spec%%:*}; pv=""; [ "$spec" != "$sc" ] && pv=${spec#*:}
  name=${spec//:/-}
  R="$(cd .. && pwd)/.superpowers/sdd/t3-review-e2e-runs/run-$name-$(date +%Y%m%d%H%M%S)"
  start=$(date +%s)
  env T3_REVIEW_E2E_LIVE=1 T3_REVIEW_E2E_SCENARIO=$sc ${pv:+T3_REVIEW_E2E_PLAYGROUND_VARIANT=$pv} \
    T3_REVIEW_E2E_ROOT="$R" T3_REVIEW_E2E_GO_MODEL=${GO_MODEL:-deepseek-v4.1-flash} \
    REVIEW_WORKER_IMAGE=sha256:364a83e6f20e6a3b2f65c17e7ce71cec70864c37d84500cde1fbf136fce06311 \
    REVIEW_DOCKER_HOST=unix://$HOME/.docker/run/docker.sock \
    vp test run --maxWorkers=1 apps/server/src/review/EndToEndReview.live.test.ts > "$O/live-runs/$SC-$name-$n.log" 2>&1
  rc=$?
  echo "$name-$n exit=$rc $(( ($(date +%s)-start)/60 ))m $(grep -E 'Tests ' "$O/live-runs/$SC-$name-$n.log")"
  mkdir -p "$O/$SC/$name/vibesec-$n"
  cp "$R/run-summary.json" "$O/$SC/$name/vibesec-$n/run-summary.json" 2>/dev/null || echo "no summary for $name-$n"
  echo "$R" > "$O/$SC/$name/vibesec-$n/run-root.txt"
done
