# Sao lưu & Khôi phục máy chủ EkoFlow (~30 phút trên máy mới)

## 1. Cấu trúc sao lưu hằng đêm (02:00 giờ VN)

- Cron `/etc/cron.d/ekoflow-pilot` chạy [`deploy/pilot/backup.sh`](../deploy/pilot/backup.sh) mỗi đêm lúc `02:00`.
- Quy trình chụp:
  1. Tạo snapshot SQLite nhất quán bằng `VACUUM INTO` (`ekoflow.db`) ngay cả khi đang có người ghi dữ liệu.
  2. Đồng bộ tăng dần thư mục tệp tải lên `uploads/`.
  3. Lưu giữ **7 bản ngày (`daily/`) + 4 bản tuần (`weekly/`)** và ghi kết quả vào bảng `backup_runs` trong DB để `/api/health` và Ops đọc.
  4. Đồng bộ qua `rclone` tới remote `crypt` (mã hoá phía máy trước khi đẩy lên Cloudflare R2 hoặc Google Drive). Nếu lỗi, gửi cảnh báo ngay qua Telegram.

---

## 2. Cấu hình `rclone` crypt (R2 hoặc Google Drive)

Chạy `sudo rclone config`:
1. Tạo remote gốc (`r2-raw` hoặc `gdrive-raw`) tới Cloudflare R2 / Google Drive.
2. Tạo thêm remote kiểu **`crypt`** tên `ekoflow-crypt` trỏ tới `r2-raw:ekoflow-backup` (hoặc `gdrive-raw:ekoflow-backup`).
3. Đặt trong `/etc/ekoflow/ekoflow.env`:
   ```env
   RCLONE_REMOTE=ekoflow-crypt:pilot
   ```

---

## 3. Lưu giữ khoá ngoài máy chủ (RẤT QUAN TRỌNG)

> **Cảnh báo:** Nếu mất các khoá dưới đây, bản sao lưu mã hoá sẽ **không thể giải mã lại được**.

Admin bắt buộc phải sao lưu an toàn vào trình quản lý mật khẩu / USB ngoại tuyến:
1. `/root/.config/rclone/rclone.conf` (chứa mật khẩu giải mã `crypt` của rclone).
2. `/mnt/data/ekoflow/vault-master.key` (khoá chính giải mã dữ liệu Vault/bí mật tổ chức).
3. `/mnt/data/ekoflow/otp-hmac.key` (hoặc `EKOFLOW_OTP_SECRET` trong env).
4. Bản sao `/etc/ekoflow/ekoflow.env`.

---

## 4. Quy trình khôi phục lên một máy mới (~30 phút)

### Bước 1 — Dựng máy chủ mới (~15 phút)
1. Cài Ubuntu Server 24.04 và chạy `sudo bash deploy/pilot/install.sh` theo [`docs/pilot-server.md`](pilot-server.md).
2. Chép lại `/etc/ekoflow/ekoflow.env`, `/root/.config/rclone/rclone.conf`, `/mnt/data/ekoflow/vault-master.key`, `/mnt/data/ekoflow/otp-hmac.key`.

### Bước 2 — Kiểm tra thử bản backup (`--dry-run`)
```bash
sudo bash /opt/ekoflow/deploy/pilot/restore.sh --dry-run
# Hoặc chỉ định ngày cụ thể:
# sudo bash /opt/ekoflow/deploy/pilot/restore.sh --date 2026-12-03 --dry-run
```
Lệnh sẽ tải bản sao lưu về thư mục tạm, chạy `PRAGMA integrity_check`, đếm số bảng / bản ghi / số tệp upload, rồi **dừng lại an toàn không ghi đè**.

### Bước 3 — Xác nhận khôi phục thật (`--confirm`)
```bash
sudo bash /opt/ekoflow/deploy/pilot/restore.sh --confirm
```
Script sẽ tự dừng `ekoflow`, thay thế `/var/lib/ekoflow/db/ekoflow.db` + `/mnt/data/ekoflow/uploads`, phân quyền `ekoflow:ekoflow` và khởi động lại dịch vụ.

### Bước 4 — Gắn lại Cloudflare Tunnel & kiểm tra
Chép tệp JSON credential tunnel (hoặc chạy `cloudflared tunnel route dns`) và xác nhận:
```bash
curl -fsS https://<APP_DOMAIN>/api/health
```
