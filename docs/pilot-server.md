# Hướng dẫn dựng máy chủ thử nghiệm EkoFlow (Ubuntu Server 24.04)

Tài liệu dành cho người không chuyên vận hành máy chủ vật lý hoặc mini-PC tại văn phòng để chạy bản thử nghiệm EkoFlow thông qua Cloudflare Tunnel (không cần IP tĩnh, không cần mở port modem).

---

## 1. Chuẩn bị BIOS phần cứng

Trước khi cài Ubuntu, nhấn `Del` / `F2` / `F10` để vào BIOS và bật 2 mục sau:
1. **Tự bật nguồn khi có điện lại:** tìm mục `AC Power Recovery`, `Restore on AC Power Loss` hoặc `After Power Loss` → chọn **Power On**.
2. **Tắt chế độ ngủ:** tắt `Sleep / S3 / Hibernate` nếu BIOS có; sau khi cài Ubuntu sẽ vô hiệu hoá suspend ở cấp hệ điều hành.
3. **Cắm dây mạng LAN trực tiếp** vào router chính (hạn chế dùng Wi-Fi cho máy chủ).

---

## 2. Phân vùng ổ đĩa & Cài đặt Ubuntu Server 24.04 LTS

Khuyến nghị cấu hình 2 ổ đĩa:
- **SSD (hệ điều hành + SQLite DB):** mount `/` và thư mục `/var/lib/ekoflow/db`.
- **HDD hoặc phân vùng dung lượng lớn (tệp tải lên & staging backup):** mount tại `/mnt/data` (script sẽ tạo `/mnt/data/ekoflow`).

Khi cài Ubuntu Server 24.04:
- Chọn **Minimal** + bật **Install OpenSSH server**.
- Tạo tài khoản quản trị (ví dụ `admin`) để SSH vào máy chủ.

Sau khi đăng nhập SSH vào máy chủ, tắt ngủ máy chủ ở cấp hệ thống:
```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

---

## 3. Tải mã nguồn & chạy `install.sh`

```bash
sudo mkdir -p /opt/ekoflow
sudo git clone <URL_REPO_EKOFLOW> /opt/ekoflow
cd /opt/ekoflow
sudo bash deploy/pilot/install.sh
```

Script `install.sh` chạy **idempotent** (chạy lại nhiều lần vẫn an toàn) và tự động:
- Cài Node 22 LTS, `cloudflared`, `smartmontools`, `sqlite3`, `rclone`, `unattended-upgrades`.
- Tạo user `ekoflow` và các thư mục `/var/lib/ekoflow/db`, `/mnt/data/ekoflow`.
- Tạo `/etc/ekoflow/ekoflow.env` (quyền `600`), build giao diện web + Ops, cài service `ekoflow.service`, xoay vòng log `journald`, và lịch bảo mật tự động **chỉ khởi động lại lúc 03:30 giờ VN**.
- Cài cron backup **02:00 giờ VN hằng đêm** và kiểm tra ổ đĩa/SMART 30 phút/lần.

---

## 4. Điền cấu hình bí mật `/etc/ekoflow/ekoflow.env`

Mở tệp cấu hình:
```bash
sudo nano /etc/ekoflow/ekoflow.env
```
Điền đầy đủ:
- `PUBLIC_BASE_URL=https://app.ekotech.io.vn` (đổi sang domain thật của bạn)
- `EKOFLOW_BEHIND_CLOUDFLARE=1`
- `RESEND_API_KEY` + `MAIL_FROM` (để gửi OTP đăng nhập)
- `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` (xem [`docs/google-oauth.md`](google-oauth.md))
- `RCLONE_REMOTE` (xem [`docs/restore.md`](restore.md))
- `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (để nhận cảnh báo backup, dung lượng <15%, lỗi SMART)

Sau khi sửa xong, khởi động lại dịch vụ và kiểm tra:
```bash
sudo systemctl restart ekoflow
curl -fsS http://127.0.0.1:3840/api/health
```

---

## 5. Trỏ tên miền bằng Cloudflare Tunnel

1. Đăng nhập Cloudflare (chỉ thực hiện lần đầu trên trình duyệt):
   ```bash
   sudo cloudflared tunnel login
   ```
2. Tạo tunnel và ghi nhớ UUID:
   ```bash
   sudo cloudflared tunnel create ekoflow-pilot
   ```
3. Tạo `/etc/cloudflared/config.yml` dựa theo `deploy/pilot/cloudflared-config.yml.example`, thay `<TUNNEL_UUID>` và `<APP_DOMAIN>`:
   ```yaml
   tunnel: <TUNNEL_UUID>
   credentials-file: /etc/cloudflared/<TUNNEL_UUID>.json

   ingress:
     - hostname: app.ekotech.io.vn
       service: http://127.0.0.1:3840
     - service: http_status:404
   ```
4. Trỏ DNS tự động và cài `cloudflared` thành service:
   ```bash
   sudo cloudflared tunnel route dns ekoflow-pilot app.ekotech.io.vn
   sudo cloudflared service install
   sudo systemctl enable --now cloudflared
   ```

---

## 6. Cập nhật phiên bản mới

Mỗi khi có bản mới, chạy 1 lệnh:
```bash
sudo bash /opt/ekoflow/deploy/pilot/update.sh
```
Script sẽ kéo code mới, `npm ci`, build client + ops, restart `ekoflow` và gọi `/api/health`. Nếu sau cập nhật máy chủ không phản hồi khoẻ mạnh, script **tự động quay lại commit cũ**.
