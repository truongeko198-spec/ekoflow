#!/usr/bin/env bash
set -euo pipefail

# Restore EkoFlow from backup (rclone crypt remote or local snapshot folder).
# Usage:
#   restore.sh [--date YYYY-MM-DD] [--source /path/to/snap] [--dry-run] [--confirm]
APP_DIR="${EKOFLOW_APP_DIR:-/opt/ekoflow}"
ENV_FILE="${EKOFLOW_ENV_FILE:-/etc/ekoflow/ekoflow.env}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

DATE_ARG=""
SOURCE_ARG=""
DRY_RUN=1
CONFIRM=0
DB_TARGET="${EKOFLOW_DB_PATH:-/var/lib/ekoflow/db/ekoflow.db}"
DATA_ROOT="${EKOFLOW_DATA_ROOT:-/mnt/data/ekoflow}"
UPLOADS_TARGET="${DATA_ROOT}/uploads"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --date) DATE_ARG="${2:-}"; shift 2 ;;
    --source) SOURCE_ARG="${2:-}"; shift 2 ;;
    --db-target) DB_TARGET="${2:-}"; shift 2 ;;
    --uploads-target) UPLOADS_TARGET="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --confirm) CONFIRM=1; DRY_RUN=0; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

TMP_FETCH=""
cleanup() {
  if [[ -n "$TMP_FETCH" && -d "$TMP_FETCH" ]]; then
    rm -rf "$TMP_FETCH"
  fi
}
trap cleanup EXIT

RESOLVED_SRC="$SOURCE_ARG"
if [[ -z "$RESOLVED_SRC" ]]; then
  if [[ -n "${RCLONE_REMOTE:-}" ]]; then
    TMP_FETCH="$(mktemp -d /tmp/ekoflow-rclone-restore-XXXXXX)"
    if [[ -z "$DATE_ARG" ]]; then
      DATE_ARG="$(rclone lsf "${RCLONE_REMOTE}/daily" --dirs-only | sed 's:/$::' | sort | tail -n 1)"
    fi
    if [[ -z "$DATE_ARG" ]]; then
      echo "[restore] Khong tim thay ban backup nao tren ${RCLONE_REMOTE}/daily" >&2
      exit 1
    fi
    echo "[restore] Tai ban backup ngay ${DATE_ARG} tu ${RCLONE_REMOTE}..."
    rclone copy "${RCLONE_REMOTE}/daily/${DATE_ARG}" "$TMP_FETCH"
    RESOLVED_SRC="$TMP_FETCH"
  else
    STAGING_DIR="${BACKUP_LOCAL_STAGING:-${DATA_ROOT}/backup-staging}"
    if [[ -z "$DATE_ARG" ]]; then
      DATE_ARG="$(ls -1 "${STAGING_DIR}/daily" 2>/dev/null | sort | tail -n 1 || true)"
    fi
    RESOLVED_SRC="${STAGING_DIR}/daily/${DATE_ARG}"
  fi
fi

if [[ ! -d "$RESOLVED_SRC" ]]; then
  echo "[restore] Thu muc backup khong ton tai: ${RESOLVED_SRC}" >&2
  exit 1
fi

if (( DRY_RUN == 1 )) || (( CONFIRM == 0 )); then
  echo "[restore] Kiem tra thu (--dry-run) khong ghi de du lieu..."
  node "${APP_DIR}/server/utils/pilotBackup.mjs" restore --source "$RESOLVED_SRC" --dry-run
  echo "[restore] De ghi de thuc su, hay dung service ekoflow va chay lai voi co --confirm."
  exit 0
fi

echo "[restore] Dung service ekoflow (neu dang chay) truoc khi ghi de..."
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet ekoflow; then
  systemctl stop ekoflow
fi

node "${APP_DIR}/server/utils/pilotBackup.mjs" restore \
  --source "$RESOLVED_SRC" \
  --db-target "$DB_TARGET" \
  --uploads-target "$UPLOADS_TARGET" \
  --confirm

chown -R ekoflow:ekoflow "$(dirname "$DB_TARGET")" "$UPLOADS_TARGET" 2>/dev/null || true
if command -v systemctl >/dev/null 2>&1; then
  systemctl start ekoflow || true
fi
echo "[restore] Khoi phuc hoan tat."
