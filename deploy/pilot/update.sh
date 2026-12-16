#!/usr/bin/env bash
set -euo pipefail

# Zero-panic update script with automatic rollback if /api/health fails.
APP_DIR="${EKOFLOW_APP_DIR:-/opt/ekoflow}"
ENV_FILE="${EKOFLOW_ENV_FILE:-/etc/ekoflow/ekoflow.env}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PORT_VAL="${PORT:-3840}"
HEALTH_URL="http://127.0.0.1:${PORT_VAL}/api/health"

cd "$APP_DIR"
PREV_REV="$(git rev-parse HEAD)"

rollback() {
  echo "[update] Health check that bai! Dang quay ve phien ban truoc (${PREV_REV})..." >&2
  git reset --hard "$PREV_REV"
  su -s /bin/bash ekoflow -c "cd '$APP_DIR' && npm ci && npm run build && npm run build:ops" || true
  systemctl restart ekoflow
  exit 1
}

echo "[update] Keo ma nguon moi nhat (commit truoc: ${PREV_REV})..."
git fetch --all --prune
git pull --ff-only

echo "[update] Cai dependency & build client/ops..."
if ! su -s /bin/bash ekoflow -c "cd '$APP_DIR' && npm ci && npm run build && npm run build:ops"; then
  rollback
fi

echo "[update] Khoi dong lai service ekoflow..."
systemctl restart ekoflow

OK=0
for _ in $(seq 1 25); do
  if curl -fsS -m 3 "$HEALTH_URL" | grep -q '"ok":true'; then
    OK=1
    break
  fi
  sleep 1
done

if (( OK == 0 )); then
  rollback
fi

echo "[update] Cap nhat thanh cong! /api/health OK tai commit $(git rev-parse --short HEAD)"
