#!/usr/bin/env bash
# Capped scheduled jobs (replaces the GitHub Actions crons, which stopped: account billing lock). Runs from a dedicated clone.
set -uo pipefail
MODE="$1"; D="${CAPPED_OPS:-$(cd "$(dirname "$0")" && pwd)}"; cd "$D/live-clone"
log() { echo "$(date -u +%FT%TZ) $MODE $*" >> "$D/jobs.log"; }
if [ "$MODE" = keeper ]; then
  out=$(hsec exec --only CAPPED_KEEPER_TOKEN -- bash -c 'curl -sS --max-time 240 -X POST https://hk-perps-and-prediction-m.fly.dev/api/keeper -H "x-keeper-token: $CAPPED_KEEPER_TOKEN"' 2>&1 | head -c 1500)
  log "$out"
  # free devnet SOL for the demo wallet when the Jumpbit faucet has funds (0.1 SOL per wallet per day, no CAPTCHA)
  jb=$(curl -s -m 30 -X POST https://api.jumpbit.io/api/v1/devnet-faucet/airdrop -H 'content-type: application/json' -d '{"address":"8W3JiEhCsnao1T1r7KwiArzwjxBp4TMy7tBy6R9NaWZX","amount":0.1}' | head -c 300)
  log "jumpbit $jb"; exit 0
fi
git pull -q --rebase || git reset -q --hard origin/main
case "$MODE" in
  snapshot-keep) args="snapshot --keep" ;;
  board) nice -n 10 hsec exec --only HELIUS_API_KEY -- node scripts/live.mjs progress >/tmp/capped-progress.out 2>&1; args="snapshot" ;;
  resolve) args="resolve-due" ;;
  progress) args="progress" ;;
  *) log "bad mode"; exit 2 ;;
esac
out=$(nice -n 10 hsec exec --only HELIUS_API_KEY -- node scripts/live.mjs $args 2>/tmp/capped-$MODE.err | head -c 1200)
code=$?
log "exit=$code $(echo "$out" | tr -d '\n' | head -c 400) $(tail -c 300 /tmp/capped-$MODE.err | tr '\n' ' ')"
git add data/live
git -c user.name=capped-live -c user.email=capped-live@users.noreply.github.com diff --cached --quiet || git -c user.name=capped-live -c user.email=capped-live@users.noreply.github.com commit -q -m "live: $(date -u +%Y-%m-%dT%H:%MZ) $MODE"
for i in 1 2 3; do git pull -q --rebase && git push -q && break; sleep 5; done
