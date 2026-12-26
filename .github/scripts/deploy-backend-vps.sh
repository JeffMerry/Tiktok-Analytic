#!/usr/bin/env bash
# Runs on the VPS (sent over SSH by .github/workflows/deploy-backend.yml).
# Moves the git checkout that pm2 runs forward to the given commit, rebuilds the backend beside the
# running build, swaps it in, restarts pm2 and checks the API. Any failure puts the previous build back.
# Usage: deploy-backend-vps.sh <commit sha>     FORCE=1 rebuilds even when backend/ did not change.
set -euo pipefail

sha="$1"
app="$HOME/apps/Tiktok-Analytic"
process="tiktok-analytics"
cd "$app"

git fetch --quiet origin
git cat-file -e "$sha^{commit}"
old="$(git rev-parse HEAD)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "The checkout on the VPS has local changes; deploy stopped so they are not lost." >&2
  git status --short --untracked-files=no >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$old" "$sha"; then
  echo "$sha does not follow the deployed commit $old; deploy stopped." >&2
  exit 1
fi

git merge --ff-only --quiet "$sha"
echo "Checkout: ${old:0:7} -> ${sha:0:7}"
if git diff --quiet "$old" "$sha" -- backend && [ "${FORCE:-0}" != 1 ]; then
  echo "No backend changes; pm2 left running."
  exit 0
fi

# Before entering backend/: git reads these paths from the current directory.
deps_changed=0
git diff --quiet "$old" "$sha" -- backend/package.json backend/package-lock.json || deps_changed=1
cd backend

restore() {
  echo "Deploy failed; restoring ${old:0:7}." >&2
  cd "$app" && git reset --quiet --hard "$old" && cd backend
  if [ "$deps_changed" = 1 ]; then npm ci --no-audit --no-fund >&2; fi
  if [ -d dist.prev ]; then rm -rf dist.failed; mv dist dist.failed; mv dist.prev dist; fi
  pm2 restart "$process" --update-env >/dev/null
}
trap restore ERR

if [ "$deps_changed" = 1 ]; then npm ci --no-audit --no-fund; fi
rm -rf dist.next
npx tsc --outDir dist.next
rm -rf dist.prev
mv dist dist.prev
mv dist.next dist
pm2 restart "$process" --update-env >/dev/null

port="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '"'"'"' \r')"
for attempt in $(seq 1 15); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${port:-5001}/api/social/collection"; then
    trap - ERR
    rm -rf dist.prev dist.failed
    echo "Backend ${sha:0:7} is running."
    exit 0
  fi
  sleep 2
done
echo "The API did not answer after the restart." >&2
false
