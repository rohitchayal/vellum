#!/usr/bin/env bash
# Live Gemini run through the UI. Uses VELLUM_GEMINI_API_KEY from the environment; never prints it.
# Usage: scripts/live-run.sh <round> [playwright args]
set -euo pipefail
cd "$(dirname "$0")/.."
round="${1:-r1}"; shift || true
unset GEMINI_API_KEY GEMINI_KEY_LIVE_NEW
pkill -f "node dist-server/index.js" 2>/dev/null || true
pnpm build >/dev/null
VELLUM_RATE_LIMIT=300 VELLUM_ANSWER_CACHE=0 NODE_ENV=production VELLUM_LOG_TOKENS=1 VELLUM_GEMINI_THINKING="${VELLUM_GEMINI_THINKING:-LOW}" PORT=4731 nohup node dist-server/index.js > "/workspace/ereaders/live-results/server-$round.log" 2>&1 &
sleep 1.5
VELLUM_LIVE=1 VELLUM_LIVE_ROUND="$round" pnpm exec playwright test e2e/live.spec.ts --reporter=line "$@" || status=$?
pkill -f "node dist-server/index.js" 2>/dev/null || true
exit "${status:-0}"
