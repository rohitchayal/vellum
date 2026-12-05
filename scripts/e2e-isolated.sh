#!/usr/bin/env bash
# Run Playwright on shifted ports (+100) from a scratch copy, so it never collides with another suite or reuses its servers.
# usage: scripts/e2e-isolated.sh e2e/bin.spec.ts [--project=chromium ...]
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
RUN="${VELLUM_E2E_DIR:-/workspace/ereaders/e2e-run-$(basename "$SRC")}"
rm -rf "$RUN"; mkdir -p "$RUN"
tar -C "$SRC" --exclude=./node_modules --exclude=./.git --exclude=./test-results --exclude=./dist --exclude=./dist-server --exclude=./e2e/fixtures -cf - . | tar -C "$RUN" -xf -
ln -sfn "$SRC/node_modules" "$RUN/node_modules"
# e2e/fixtures is git-ignored (real EPUBs and media); copy it from this tree (or the main checkout)
FIX="$SRC/e2e/fixtures"; [ -e "$FIX" ] || FIX=/workspace/ereaders/app/e2e/fixtures
cp -aL "$FIX" "$RUN/e2e/fixtures"
cd "$RUN"
for f in playwright.config.ts e2e/*.ts e2e/*.mjs; do
  sed -i -e 's/4731/4831/g; s/4733/4833/g; s/4734/4834/g; s/4798/4898/g; s/4799/4899/g; s#/tmp/vellum-sync-e2e#/tmp/vellum-sync-e2e-iso#g' "$f"
done
sed -i 's/VELLUM_ALLOW_PRIVATE_FETCH=1 pnpm start/VELLUM_ALLOW_PRIVATE_FETCH=1 PORT=4831 pnpm start/' playwright.config.ts
pnpm build >/dev/null 2>&1 || npm run build
unset GEMINI_API_KEY VELLUM_GEMINI_API_KEY
exec npx playwright test "$@"
