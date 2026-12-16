#!/usr/bin/env bash
set -euo pipefail

# Host disk space (<15% free) and SMART health monitor with Telegram alerts.
ENV_FILE="${EKOFLOW_ENV_FILE:-/etc/ekoflow/ekoflow.env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

send_telegram() {
  local msg="$1"
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${TELEGRAM_CHAT_ID:-}" ]]; then
    return 0
  fi
  curl -fsS -m 10 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    -d "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=${msg}" >/dev/null || true
}

HOST_LABEL="$(hostname -s)"
ALERTS=""

for mount_path in "/" "${EKOFLOW_DATA_ROOT:-/mnt/data/ekoflow}" "$(dirname "${EKOFLOW_DB_PATH:-/var/lib/ekoflow/db/ekoflow.db}")"; do
  if [[ -d "$mount_path" ]]; then
    used_pct="$(df -P "$mount_path" | awk 'NR==2 {gsub("%","",$5); print $5}')"
    if [[ -n "$used_pct" ]]; then
      free_pct=$((100 - used_pct))
      if (( free_pct < 15 )); then
        ALERTS="${ALERTS}\n- Ổ đĩa tại ${mount_path} chỉ còn ${free_pct}% dung lượng trống (${used_pct}% đã dùng)."
      fi
    fi
  fi
done

if command -v smartctl >/dev/null 2>&1; then
  for dev in $(lsblk -dnpo NAME,TYPE 2>/dev/null | awk '$2=="disk" {print $1}'); do
    out="$(smartctl -H "$dev" 2>&1 || true)"
    if echo "$out" | grep -qiE "FAILED|BAD|CRITICAL|PRE-FAIL"; then
      ALERTS="${ALERTS}\n- SMART cảnh báo lỗi ổ ${dev}: $(echo "$out" | tail -n 3 | tr '\n' ' ')"
    fi
  done
fi

if [[ -n "$ALERTS" ]]; then
  MSG="[EkoFlow Host Alert - ${HOST_LABEL}]${ALERTS}"
  echo -e "$MSG" >&2
  send_telegram "$MSG"
  exit 2
fi

echo "[monitor-host] OK (${HOST_LABEL})"
