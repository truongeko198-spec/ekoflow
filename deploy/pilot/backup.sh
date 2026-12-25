#!/usr/bin/env bash
set -euo pipefail

# Nightly 02:00 VN backup: consistent SQLite snapshot + incremental uploads + rclone crypt sync (7 daily / 4 weekly)
APP_DIR="${EKOFLOW_APP_DIR:-/opt/ekoflow}"
ENV_FILE="${EKOFLOW_ENV_FILE:-/etc/ekoflow/ekoflow.env}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

DB_PATH="${EKOFLOW_DB_PATH:-/var/lib/ekoflow/db/ekoflow.db}"
DATA_ROOT="${EKOFLOW_DATA_ROOT:-/mnt/data/ekoflow}"
UPLOADS_DIR="${DATA_ROOT}/uploads"
STAGING_DIR="${BACKUP_LOCAL_STAGING:-${DATA_ROOT}/backup-staging}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"

send_telegram() {
  local msg="$1"
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${TELEGRAM_CHAT_ID:-}" ]]; then
    return 0
  fi
  curl -fsS -m 10 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    -d "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=${msg}" >/dev/null || true
}

on_error() {
  local code="$1"
  send_telegram "[EkoFlow Backup Failed] Server $(hostname -s) gap loi khi sao luu dem (exit ${code}). Kiem tra /var/log/ekoflow-backup.log."
  exit "$code"
}
trap 'on_error $?' ERR

echo "[backup] Starting consistent SQLite + uploads backup..."
DEST_LABEL="${RCLONE_REMOTE:-$STAGING_DIR}"
OUT_JSON="$(node "${APP_DIR}/server/utils/pilotBackup.mjs" backup --db "$DB_PATH" --uploads "$UPLOADS_DIR" --dest "$STAGING_DIR" --dest-label "$DEST_LABEL")"
echo "[backup] Snapshot created: $OUT_JSON"

if [[ -n "$RCLONE_REMOTE" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "[backup] ERROR: rclone not installed" >&2
    exit 1
  fi
  echo "[backup] Syncing daily (7), weekly (4), and uploads-latest to ${RCLONE_REMOTE}..."
  rclone sync "${STAGING_DIR}/daily" "${RCLONE_REMOTE}/daily" --delete-after --transfers 4 --fast-list
  if [[ -d "${STAGING_DIR}/weekly" ]]; then
    rclone sync "${STAGING_DIR}/weekly" "${RCLONE_REMOTE}/weekly" --delete-after --transfers 4 --fast-list
  fi
  if [[ -d "${STAGING_DIR}/uploads-latest" ]]; then
    rclone sync "${STAGING_DIR}/uploads-latest" "${RCLONE_REMOTE}/uploads-latest" --transfers 4 --fast-list
  fi
  if [[ -d "${STAGING_DIR}/cloud-store-latest" ]]; then
    rclone sync "${STAGING_DIR}/cloud-store-latest" "${RCLONE_REMOTE}/cloud-store-latest" --transfers 4 --fast-list
  fi
  echo "[backup] Off-machine rclone sync completed."
else
  echo "[backup] RCLONE_REMOTE is empty, skipping rclone sync."
fi

if [[ -n "${EKOFLOW_BACKUP_S3_BUCKET:-}" ]]; then
  echo "[backup] Encrypted upload to S3-compatible storage..."
  node "${APP_DIR}/server/utils/offsiteBackup.mjs" backup --db "$DB_PATH" --data-root "$DATA_ROOT"
fi
