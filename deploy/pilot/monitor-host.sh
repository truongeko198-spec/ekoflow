#!/usr/bin/env bash
set -euo pipefail

# Host disk space (<15% free), SMART health and app runtime metrics monitor with Telegram alerts.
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

# App runtime metrics from /api/health/ready (platform admin session token required).
if [[ -n "${EKOFLOW_MONITOR_TOKEN:-}" ]] && command -v node >/dev/null 2>&1; then
  READY_URL="${EKOFLOW_MONITOR_URL:-http://127.0.0.1:${PORT:-3840}/api/health/ready}"
  ready_json="$(printf 'header = "Authorization: Bearer %s"\n' "$EKOFLOW_MONITOR_TOKEN" \
    | curl -sS -m 15 -K - "$READY_URL" 2>/dev/null || true)"
  runtime_alerts="$(
    READY_JSON="$ready_json" \
    LOOP_P99_MAX="${EKOFLOW_ALERT_LOOP_P99_MS:-200}" \
    DISK_USED_MAX="${EKOFLOW_ALERT_DISK_USED_PCT:-85}" \
    WS_MAX="${EKOFLOW_ALERT_WS_MAX:-5000}" \
    SLOW_MAX="${EKOFLOW_ALERT_SLOW_QUERY_MS:-2000}" \
    node -e '
      const out = [];
      let r;
      try { r = JSON.parse(process.env.READY_JSON || ""); } catch { r = null; }
      if (!r) out.push("- Không đọc được /api/health/ready.");
      else if (!r.runtime) out.push("- /api/health/ready không trả số liệu runtime (token hết hạn hoặc không phải quản trị nền tảng).");
      else {
        if (r.ok === false) out.push("- Máy chủ báo chưa sẵn sàng (ready=false).");
        const rt = r.runtime;
        const loop = rt.event_loop?.last_window || rt.event_loop?.current;
        if (loop && loop.p99_ms > Number(process.env.LOOP_P99_MAX)) out.push(`- Độ trễ vòng sự kiện p99 ${loop.p99_ms} ms (max ${loop.max_ms} ms).`);
        if (rt.disk && rt.disk.used_pct > Number(process.env.DISK_USED_MAX)) out.push(`- Đĩa dữ liệu đã dùng ${rt.disk.used_pct}%.`);
        const ws = rt.websocket?.connections || 0;
        if (ws > Number(process.env.WS_MAX)) out.push(`- Số kết nối WebSocket ${ws}.`);
        const top = rt.slow_queries?.top?.[0];
        if (top && top.max_ms > Number(process.env.SLOW_MAX)) out.push(`- Truy vấn chậm nhất ${top.max_ms} ms (${top.count} lần): ${top.sql.slice(0, 120)}`);
      }
      process.stdout.write(out.join("\\n"));
    '
  )"
  if [[ -n "$runtime_alerts" ]]; then
    ALERTS="${ALERTS}\n${runtime_alerts}"
  fi
fi

if [[ -n "$ALERTS" ]]; then
  MSG="[EkoFlow Host Alert - ${HOST_LABEL}]${ALERTS}"
  echo -e "$MSG" >&2
  send_telegram "$MSG"
  exit 2
fi

echo "[monitor-host] OK (${HOST_LABEL})"
