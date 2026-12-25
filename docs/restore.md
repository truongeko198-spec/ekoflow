# Sao lưu & Khôi phục máy chủ EkoFlow (~30 phút trên máy mới)

## 1. Cấu trúc sao lưu hằng đêm (02:00 giờ VN)

- Cron `/etc/cron.d/ekoflow-pilot` chạy [`deploy/pilot/backup.sh`](../deploy/pilot/backup.sh) mỗi đêm lúc `02:00`.
- Quy trình chụp:
  1. Tạo snapshot SQLite nhất quán bằng `VACUUM INTO` (`ekoflow.db`) ngay cả khi đang có người ghi dữ liệu.
  2. Đồng bộ tăng dần thư mục tệp tải lên `uploads/` và các khối dữ liệu EkoDrive (`cloud-store-latest/`).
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

## 2b. Sao lưu mã hoá tới kho chuẩn S3 (không cần rclone)

EkoFlow tự đẩy bản sao lưu lên mọi kho chuẩn S3 (AWS S3, Cloudflare R2, Backblaze B2, Wasabi hoặc MinIO tự dựng). Mọi tệp được mã hoá AES-256-GCM trên máy chủ trước khi gửi đi, nên nhà cung cấp kho chỉ thấy dữ liệu đã mã hoá.

Nội dung mỗi lần sao lưu:
- Bản chụp SQLite nhất quán, nén gzip. Giữ 7 bản ngày và 4 bản tuần; bản tuần được lưu vào Chủ nhật theo giờ Việt Nam.
- Các khối dữ liệu của EkoDrive. Mỗi khối chỉ gửi một lần, vì khối không bao giờ thay đổi.
- Thư mục `uploads/`. Chỉ gửi lại tệp có kích thước hoặc thời điểm sửa đổi khác lần trước.
- Tệp `vault-master.key` và `otp-hmac.key`, nếu các khoá này đang nằm trong thư mục dữ liệu chứ không đặt qua biến môi trường.

Cấu hình trong `/etc/ekoflow/ekoflow.env`:
```env
EKOFLOW_BACKUP_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
EKOFLOW_BACKUP_S3_REGION=auto
EKOFLOW_BACKUP_S3_BUCKET=ekoflow-backup
EKOFLOW_BACKUP_S3_PREFIX=prod
EKOFLOW_BACKUP_S3_ACCESS_KEY_ID=...
EKOFLOW_BACKUP_S3_SECRET_ACCESS_KEY=...
EKOFLOW_BACKUP_ENCRYPTION_KEY=<openssl rand -hex 32>
# Chỉ đặt khi máy chủ không chạy cron backup.sh: chạy trong tiến trình EkoFlow vào giờ này (giờ VN)
# EKOFLOW_BACKUP_OFFSITE_HOUR=2
```

`backup.sh` sẽ tự chạy phần này khi có `EKOFLOW_BACKUP_S3_BUCKET`. Trạng thái lần chạy gần nhất hiện ở mục Platform Ops.

Lệnh thủ công:
```bash
node server/utils/offsiteBackup.mjs backup --db "$EKOFLOW_DB_PATH" --data-root "$EKOFLOW_DATA_ROOT"
node server/utils/offsiteBackup.mjs list
# Kiểm tra bản mới nhất mà không ghi gì
node server/utils/offsiteBackup.mjs restore
# Khôi phục bản ngày 2027-01-05 vào một thư mục trống
node server/utils/offsiteBackup.mjs restore --date 2027-01-05 --db-target /var/lib/ekoflow/db/ekoflow.db --data-target /mnt/data/ekoflow --confirm
```

> `EKOFLOW_BACKUP_ENCRYPTION_KEY` phải được cất ở nơi khác ngoài máy chủ, ví dụ trình quản lý mật khẩu. Thiếu khoá này thì không đọc được bản sao lưu. Ai có khoá này cùng quyền đọc kho cũng đọc được toàn bộ dữ liệu, kể cả các khoá chính đi kèm.

---

## 3. Lưu giữ khoá ngoài máy chủ (RẤT QUAN TRỌNG)

> **Cảnh báo:** Nếu mất các khoá dưới đây, bản sao lưu mã hoá sẽ **không thể giải mã lại được**.

Admin bắt buộc phải sao lưu an toàn vào trình quản lý mật khẩu / USB ngoại tuyến:
1. `/root/.config/rclone/rclone.conf` (chứa mật khẩu giải mã `crypt` của rclone).
2. `/mnt/data/ekoflow/vault-master.key` (khoá chính giải mã dữ liệu Vault/bí mật tổ chức).
3. `/mnt/data/ekoflow/otp-hmac.key` (hoặc `EKOFLOW_OTP_SECRET` trong env).
4. Bản sao `/etc/ekoflow/ekoflow.env`.
5. `EKOFLOW_BACKUP_ENCRYPTION_KEY` nếu dùng sao lưu tới kho chuẩn S3.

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
