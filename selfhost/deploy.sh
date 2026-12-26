#!/usr/bin/env bash
# Idempotent deploy script for self-hosted PokéRogue (frontend + login/save backend) on gcp-dev.
# Usage:
#   ./selfhost/deploy.sh               # rebuild frontend & deploy frontend + backend
#   ./selfhost/deploy.sh --backend-only
#   ./selfhost/deploy.sh --skip-build

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${POKEROGUE_REMOTE_HOST:-gcp-dev}"
SITE_ORIGIN="${POKEROGUE_SITE_ORIGIN:-https://poke.8472916.xyz}"
API_URL="${SITE_ORIGIN}/api"

BACKEND_ONLY=0
SKIP_BUILD=0
for arg in "$@"; do
  case "$arg" in
    --backend-only) BACKEND_ONLY=1 ;;
    --skip-build)   SKIP_BUILD=1 ;;
    *) echo "Unknown arg: $arg" >&2; exit 2 ;;
  esac
done

echo "[1/3] Running backend tests locally..."
python3 -W default -m unittest discover -s "${REPO_ROOT}/selfhost/backend" -v

echo "[2/3] Deploying backend to ${REMOTE_HOST}..."
BACKEND_FILES=()
for f in duo_battle.py duel_battle.py duel_species.json duo_rooms.py dream_pool.json species_catalog.json server.py admin.html; do
  if [ -f "${REPO_ROOT}/selfhost/backend/${f}" ]; then
    BACKEND_FILES+=("${REPO_ROOT}/selfhost/backend/${f}")
  fi
done
scp "${BACKEND_FILES[@]}" "${REMOTE_HOST}:/opt/pokerogue/backend/"
ssh "${REMOTE_HOST}" 'chmod 755 /opt/pokerogue/backend/server.py && chmod 644 /opt/pokerogue/backend/admin.html && sudo systemctl restart pokerogue-backend.service && sleep 1 && curl -fsS http://127.0.0.1:8001/health && echo ""'

if [ "$BACKEND_ONLY" -eq 1 ]; then
  echo "Backend-only deploy complete."
  exit 0
fi

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "[3/3] Building PokéRogue frontend (VITE_SERVER_URL=${API_URL})..."
  (
    cd "${REPO_ROOT}"
    VITE_BYPASS_LOGIN=0 \
    VITE_BYPASS_TUTORIAL=0 \
    VITE_SERVER_URL="${API_URL}" \
    NODE_ENV=production \
    CI=1 \
    pnpm build
  )
fi

ASSETS_SHA="$(git -C "${REPO_ROOT}" submodule status assets | awk '{print $1}' | sed 's/^[+-]//')"
echo "Ensuring pokerogue-assets@${ASSETS_SHA} on ${REMOTE_HOST}..."
ssh "${REMOTE_HOST}" "TARGET_SHA=${ASSETS_SHA} bash -s" <<'REMOTE_ASSETS'
set -euo pipefail
mkdir -p /opt/pokerogue /var/www/pokerogue
if [ ! -f "/opt/pokerogue/.assets_sha_${TARGET_SHA}" ]; then
  TMP_DIR="/opt/pokerogue/assets-tar-${TARGET_SHA}"
  rm -rf "$TMP_DIR"
  mkdir -p "$TMP_DIR"
  curl -fsSL "https://github.com/pagefaultgames/pokerogue-assets/archive/${TARGET_SHA}.tar.gz" | tar -xz --strip-components=1 -C "$TMP_DIR"
  rsync -a --exclude='.github' --exclude='REUSE.toml' --exclude='LICENSES' --exclude='README.md' --exclude='biome.jsonc' --exclude='.editorconfig' --exclude='.gitignore' --exclude='.gitkeep' --exclude='lefthook.yml' --exclude='package.json' --exclude='pnpm-lock.yaml' --exclude='pnpm-workspace.yaml' --exclude='tsconfig.json' --exclude='vitest.config.ts' --exclude='test' "$TMP_DIR/" /var/www/pokerogue/
  rm -rf "$TMP_DIR"
  rm -f /opt/pokerogue/.assets_sha_*
  touch "/opt/pokerogue/.assets_sha_${TARGET_SHA}"
fi
REMOTE_ASSETS

echo "Syncing compiled bundle, locales, and minified JSON to ${REMOTE_HOST}:/var/www/pokerogue/..."
# Open tabs and the current manifest may still reference the previous hashed chunks.
rsync -az "${REPO_ROOT}/dist/assets/" "${REMOTE_HOST}:/var/www/pokerogue/assets/"
rsync -az --delete "${REPO_ROOT}/dist/locales/" "${REMOTE_HOST}:/var/www/pokerogue/locales/"
rsync -az \
  --exclude='/assets/' \
  --exclude='/asset-manifest.json' \
  --exclude='/locales/' \
  --exclude='*.ogg' \
  --exclude='*.mp3' \
  --exclude='*.wav' \
  --exclude='*.png' \
  --exclude='*.jpg' \
  --exclude='*.jpeg' \
  --exclude='*.webp' \
  --exclude='*.ttf' \
  --exclude='*.woff' \
  --exclude='*.woff2' \
  "${REPO_ROOT}/dist/" "${REMOTE_HOST}:/var/www/pokerogue/"
rsync -az "${REPO_ROOT}/dist/asset-manifest.json" "${REMOTE_HOST}:/var/www/pokerogue/asset-manifest.json"

echo "Verifying live endpoint ${SITE_ORIGIN}..."
curl -fsSI "${SITE_ORIGIN}/" | head -n 5
curl -fsS "${API_URL}/health" && echo ""
echo "Deploy complete: ${SITE_ORIGIN}"
