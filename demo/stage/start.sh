#!/bin/zsh
# Vibe-sec stage start: checks everything the demo needs, then starts the app WITHOUT
# reinstalling packages (works on a slow or absent network once packages are installed).
#
#   zsh demo-stage/start.sh            # check + start
#   zsh demo-stage/start.sh --check    # check only
#
# Runs the frozen stage checkout (.worktrees/vibe-sec-stage) against the same review data
# as the integration checkout (.worktrees/vibe-sec-int/.t3). Do not run two servers at once.
set -u
ROOT="${0:A:h:h}"
STAGE="$ROOT/.worktrees/vibe-sec-stage/product"
STATE="$ROOT/.worktrees/vibe-sec-int/.t3"
NODE_BIN="$ROOT/.worktrees/vibe-sec-m1/.superpowers/sdd/2026-10-09-m1-core-review-plan/tool-runtime/node-24.13.1-recovery-20261017/runtime/bin"
IMAGE_DIGEST="sha256:364a83e6f20e6a3b2f65c17e7ce71cec70864c37d84500cde1fbf136fce06311"
export PATH="$STAGE/node_modules/.bin:$NODE_BIN:$PATH"
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"

ok()   { print -P "%F{green}✓%f $1"; }
bad()  { print -P "%F{red}✗%f $1"; FAILED=1; }
FAILED=0

[[ -d "$STAGE/node_modules" ]] && ok "packages installed (no reinstall needed)" || bad "packages missing in $STAGE: run pnpm install there while online"
[[ "$(node --version 2>/dev/null)" == v24* ]] && ok "node $(node --version)" || bad "node 24 not found"
OC_VERSION="$(NO_COLOR=1 opencode --version 2>/dev/null | sed $'s/\e\\[[0-9;]*m//g' | head -1)"
[[ "$OC_VERSION" == "opencode v2.2.6" ]] && ok "opencode v2.2.6" || bad "opencode must be v2.2.6 (got: $OC_VERSION)"
[[ -f "$HOME/.vibe-sec/qualification.json" && -f "$HOME/.vibe-sec/preparation/manifest.json" ]] && ok "qualification and preparation manifests" || bad "manifests missing under ~/.vibe-sec"
[[ -d "$STATE" ]] && ok "review data at $STATE" || bad "review data missing: $STATE"

if ! docker info >/dev/null 2>&1; then
  print "… starting Docker Desktop"
  open -a Docker
  for i in {1..45}; do docker info >/dev/null 2>&1 && break; sleep 2; done
fi
docker info >/dev/null 2>&1 && ok "Docker running" || bad "Docker is not running"
docker images --digests --format '{{.Digest}}' 2>/dev/null | grep -qx "$IMAGE_DIGEST" && ok "review worker image present" || bad "worker image $IMAGE_DIGEST missing"

if lsof -nP -iTCP:6153 -sTCP:LISTEN >/dev/null 2>&1; then
  bad "port 6153 is busy: another Vibe-sec server is running (stop it first)"
else
  ok "port 6153 free"
fi

if curl -s -m 5 -o /dev/null https://opencode.ai; then ok "network reachable (model calls need it)"; else print -P "%F{yellow}!%f network unreachable: live reviews need OpenCode Go; use the recorded comparison"; fi

if (( FAILED )); then print -P "%F{red}Not ready.%f Fix the items above."; exit 1; fi
[[ "${1:-}" == "--check" ]] && { print -P "%F{green}Ready.%f"; exit 0; }

print "Starting Vibe-sec at http://localhost:6153 — the owner pairing link is printed below."
cd "$STAGE" || exit 1
export T3CODE_HOME="$STATE"
export T3CODE_REVIEW_PREPARATION_MANIFEST="$HOME/.vibe-sec/preparation/manifest.json"
export T3CODE_REVIEW_QUALIFICATION_MANIFEST="$HOME/.vibe-sec/qualification.json"
export T3CODE_PORT_OFFSET=420
exec node scripts/dev-runner.ts dev --home-dir "$STATE"
