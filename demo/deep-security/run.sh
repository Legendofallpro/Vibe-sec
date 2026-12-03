#!/bin/zsh
# Deep security showcase run: PentAGI attacks the throwaway notes app, then Vibe-sec
# replays each lead on a fresh managed copy with allowed and blocked users.
#   zsh run.sh attack   # needs PentAGI up and secrets/api-token filled in
#   zsh run.sh replay   # needs only Docker
#   zsh run.sh all      # both, then the readable report
set -euo pipefail
HERE=${0:A:h}
PRODUCT="$HERE/../.worktrees/vibe-sec-int/product"
RESULTS="$HERE/results"
WORKER_IMAGE=sha256:364a83e6f20e6a3b2f65c17e7ce71cec70864c37d84500cde1fbf136fce06311
export REVIEW_DOCKER_HOST="unix://$HOME/.docker/run/docker.sock"
export DOCKER_HOST="$REVIEW_DOCKER_HOST"
mkdir -p "$RESULTS"
TEST=apps/server/src/review/security/deep/DeepSecurity.live.test.ts
# DEEP_SECURITY_SCENARIO=playground targets the notes playground commit cb4dab8 instead.
export DEEP_SECURITY_SCENARIO="${DEEP_SECURITY_SCENARIO:-team-notes}"
TARGET_DIR="$HERE/target"
[[ "$DEEP_SECURITY_SCENARIO" == playground ]] && TARGET_DIR="$HERE/playground-target"

attack() {
  local token_file="$HERE/secrets/api-token"
  [[ -s "$token_file" ]] || { echo "Put the PentAGI API token in $token_file first."; exit 1; }
  local image
  image=$(docker image inspect vxcontrol/pentagi:latest --format '{{index .RepoDigests 0}}' | sed 's/.*@//')
  echo "== attack (PentAGI image $image, up to ${DEEP_SECURITY_MINUTES:-12} min)"
  ( cd "$PRODUCT" && \
    NODE_TLS_REJECT_UNAUTHORIZED=0 \
    DEEP_SECURITY_LIVE=attack \
    DEEP_SECURITY_URL=https://localhost:8443 \
    DEEP_SECURITY_TOKEN="$(<"$token_file")" \
    DEEP_SECURITY_PROVIDER="${DEEP_SECURITY_PROVIDER:-custom}" \
    DEEP_SECURITY_IMAGE="$image" \
    DEEP_SECURITY_RESULTS_DIR="$RESULTS" \
    ./node_modules/.bin/vp test run "$TEST" ) 2>&1 | tee "$HERE/logs/attack.log"
}

replay() {
  echo "== replay on a fresh managed copy"
  ( cd "$PRODUCT" && \
    DEEP_SECURITY_LIVE=replay \
    REVIEW_WORKER_IMAGE="$WORKER_IMAGE" \
    DEEP_SECURITY_TARGET_DIR="$TARGET_DIR" \
    DEEP_SECURITY_RESULTS_DIR="$RESULTS" \
    ./node_modules/.bin/vp test run "$TEST" ) 2>&1 | tee "$HERE/logs/replay.log"
}

case "${1:-all}" in
  attack) attack ;;
  replay) replay ;;
  report) node "$HERE/report.mjs" "$RESULTS" ;;
  all) attack; replay; node "$HERE/report.mjs" "$RESULTS" ;;
  *) echo "usage: zsh run.sh attack|replay|report|all"; exit 2 ;;
esac
