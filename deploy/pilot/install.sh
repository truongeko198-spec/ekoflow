#!/usr/bin/env bash
set -euo pipefail

# Idempotent Ubuntu 24.04 pilot server bootstrap script for EkoFlow.
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Vui long chay script nay voi quyen root (sudo bash install.sh)." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="/opt/ekoflow"
DB_DIR="/var/lib/ekoflow/db"
DATA_DIR="/mnt/data/ekoflow"
ENV_FILE="/etc/ekoflow/ekoflow.env"

echo "[1/7] Thiet lap mui gio Asia/Ho_Chi_Minh & cai goi he thong..."
timedatectl set-timezone Asia/Ho_Chi_Minh || true
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl gnupg ca-certificates git sqlite3 rclone smartmontools unattended-upgrades apt-listchanges

# Node.js 22 LTS (idempotent)
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
  if (( NODE_MAJOR >= 22 )); then
    NEED_NODE=0
  fi
fi
if (( NEED_NODE == 1 )); then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# cloudflared official apt repo (idempotent)
if ! command -v cloudflared >/dev/null 2>&1; then
  mkdir -p --mode=0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" | tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
  apt-get update -y
  apt-get install -y cloudflared
fi

echo "[2/7] Tao system user ekoflow va thu muc du lieu..."
if ! id -u ekoflow >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin ekoflow
fi
mkdir -p "$APP_DIR" "$DB_DIR" "$DATA_DIR" "$DATA_DIR/uploads" "$DATA_DIR/backup-staging" /etc/ekoflow /etc/cloudflared
chown -R ekoflow:ekoflow "$APP_DIR" "$DB_DIR" "$DATA_DIR"

echo "[3/7] Cau hinh bien moi truong /etc/ekoflow/ekoflow.env..."
if [[ ! -f "$ENV_FILE" ]]; then
  cp "${SCRIPT_DIR}/ekoflow.env.example" "$ENV_FILE"
fi
chown ekoflow:ekoflow "$ENV_FILE"
chmod 600 "$ENV_FILE"

echo "[4/7] Build ma nguon tai /opt/ekoflow (neu co package.json)..."
if [[ -f "${APP_DIR}/package.json" ]]; then
  su -s /bin/bash ekoflow -c "cd '$APP_DIR' && npm ci && npm run build && npm run build:ops"
else
  echo "Luu y: Hay clone/copy repo EkoFlow vao /opt/ekoflow truoc khi khoi dong service."
fi

echo "[5/7] Cai systemd service, journald cap & unattended-upgrades..."
cp "${SCRIPT_DIR}/ekoflow.service" /etc/systemd/system/ekoflow.service
mkdir -p /etc/systemd/journald.conf.d
cp "${SCRIPT_DIR}/journald-ekoflow.conf" /etc/systemd/journald.conf.d/ekoflow.conf
systemctl restart systemd-journald || true
cp "${SCRIPT_DIR}/51ekoflow-unattended" /etc/apt/apt.conf.d/51ekoflow-unattended
systemctl enable --now unattended-upgrades || true
systemctl daemon-reload
systemctl enable ekoflow
if [[ -f "${APP_DIR}/server/index.mjs" ]]; then
  systemctl restart ekoflow
fi

echo "[6/7] Cai cron backup hang dem (02:00 VN) & giam sat o dia..."
chmod 755 "${SCRIPT_DIR}/backup.sh" "${SCRIPT_DIR}/restore.sh" "${SCRIPT_DIR}/monitor-host.sh" "${SCRIPT_DIR}/update.sh" || true
cat >/etc/cron.d/ekoflow-pilot <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
0 2 * * * root ${APP_DIR}/deploy/pilot/backup.sh >> /var/log/ekoflow-backup.log 2>&1
*/30 * * * * root ${APP_DIR}/deploy/pilot/monitor-host.sh >> /var/log/ekoflow-monitor.log 2>&1
EOF
chmod 644 /etc/cron.d/ekoflow-pilot

echo "[7/7] Kiem tra SMART suc khoe o dia..."
for dev in $(lsblk -dnpo NAME,TYPE 2>/dev/null | awk '$2=="disk" {print $1}'); do
  echo "--- SMART: ${dev} ---"
  if ! smartctl -H "$dev" 2>&1 | grep -qiE "PASSED|OK"; then
    echo "[CANH BAO] O dia ${dev} co dau hieu loi SMART! Hay kiem tra truoc khi dua vao su dung." >&2
  else
    echo "SMART ${dev}: OK"
  fi
done

echo ""
echo "=== HOAN TAT BUOC CAI MAY CHU ==="
echo "Buoc tiep theo cau hinh Cloudflare Tunnel:"
echo "  1. sudo cloudflared tunnel login"
echo "  2. sudo cloudflared tunnel create ekoflow-pilot"
echo "  3. Dien <TUNNEL_UUID> va <APP_DOMAIN> vao /etc/cloudflared/config.yml (mau: deploy/pilot/cloudflared-config.yml.example)"
echo "  4. sudo cloudflared tunnel route dns ekoflow-pilot <APP_DOMAIN>"
echo "  5. sudo cloudflared service install && sudo systemctl enable --now cloudflared"
echo "Xem huong dan chi tiet tai docs/pilot-server.md"
