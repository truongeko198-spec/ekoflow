# Chạy EkoFlow trên laptop Windows (qua Cloudflare Tunnel)

Laptop chạy máy chủ EkoFlow, Cloudflare Tunnel đưa `https://app.ekotech.io.vn` về laptop.
Không cần mở port trên modem, không cần IP tĩnh.

## Cần chuẩn bị

- Windows 10/11, nên có ít nhất 8 GB RAM và 20 GB ổ trống.
- Laptop luôn cắm sạc và nối mạng ổn định (nên dùng dây LAN nếu được).
- Tunnel `ekoflow-laptop` đã tạo trong Cloudflare, trỏ `app.ekotech.io.vn` về `http://127.0.0.1:3840`.

## 1. Cài EkoFlow

Mở **PowerShell bằng Run as administrator**, tải script rồi chạy:

```powershell
mkdir C:\EkoFlow -Force; cd C:\EkoFlow
Invoke-WebRequest https://raw.githubusercontent.com/truongeko198-spec/ekoflow/main/deploy/windows/install-ekoflow.ps1 -OutFile install-ekoflow.ps1
powershell -ExecutionPolicy Bypass -File .\install-ekoflow.ps1 -AdminEmail trantruong@ekotech.io.vn
```

Script sẽ:

1. Cài Node.js LTS và Git qua `winget` nếu máy chưa có.
2. Tải mã nguồn về `C:\EkoFlow\app`, cài thư viện, build giao diện và bảng điều khiển EkoTech.
3. Tạo `C:\EkoFlow\ekoflow.env` (`PORT=3840`, `EKOFLOW_BEHIND_CLOUDFLARE=1`, `PUBLIC_BASE_URL=https://app.ekotech.io.vn`, dữ liệu ở `C:\EkoFlow\data`). Chỉ quản trị viên Windows đọc được file này.
4. Đăng ký tác vụ **EkoFlow Server** trong Task Scheduler: chạy nền bằng tài khoản SYSTEM ngay khi bật máy (không cần đăng nhập Windows), tự khởi động lại nếu bị tắt.
5. Tắt chế độ ngủ khi cắm sạc và giữ máy chạy khi gập nắp (bỏ qua bằng `-SkipPowerSettings`).

Máy chủ chỉ nghe ở `127.0.0.1`, người ngoài không vào thẳng laptop được, chỉ qua Tunnel.

Mật khẩu admin lần đầu: nếu không đặt `EKOFLOW_ADMIN_PASSWORD` trong `ekoflow.env` trước khi chạy lần đầu, mật khẩu ngẫu nhiên được ghi vào `C:\EkoFlow\logs\server.log`. Đổi mật khẩu ngay sau khi đăng nhập.

## 2. Cài Cloudflare Tunnel connector

Bạn tự làm bước này để mã token không đi qua ai khác:

```powershell
winget install --id Cloudflare.cloudflared -e
cloudflared.exe service install <TOKEN>
```

Lấy `<TOKEN>` trong Cloudflare: **Zero Trust → Networks → Tunnels → ekoflow-laptop → Install connector → Windows**.
Connector cũng chạy nền và tự khởi động cùng Windows.

## 3. Kiểm tra

- Trên laptop: mở `http://127.0.0.1:3840`.
- Từ điện thoại dùng 4G: mở `https://app.ekotech.io.vn`.
- Tác vụ nền: `Get-ScheduledTask -TaskName "EkoFlow Server"`.
- Nhật ký: `C:\EkoFlow\logs\server.log`.

## 4. Bảng điều khiển EkoTech (Platform Ops)

Chỉ mở được trên chính laptop, không đi qua Tunnel:

- Địa chỉ: `http://127.0.0.1:3841`
- Đăng nhập bằng tài khoản quản trị nền tảng: email trong `EKOFLOW_ADMIN_EMAIL` (mặc định `trantruong@ekotech.io.vn`).

## 5. Cập nhật

Chạy lại đúng lệnh ở mục 1. Script lấy mã mới, build lại và khởi động lại EkoFlow. Dữ liệu và `ekoflow.env` giữ nguyên.

## Lưu ý khi dùng laptop làm máy chủ

- **Họp video tối đa 5 người.** Tunnel chỉ chuyển web và WebSocket, không chuyển luồng UDP mà máy chủ họp LiveKit cần, nên cuộc họp nối trực tiếp giữa các máy. Muốn họp đông hơn cần một VPS có mở port UDP (xem `deploy/README.md` mục 5).
- **Giữ máy chạy:** cắm sạc liên tục, không tắt máy, không để Windows Update tự khởi động lại trong giờ làm (đặt Active hours trong Windows Update). Sau khi khởi động lại, EkoFlow và connector tự chạy lại.
- **Pin:** nếu hãng laptop có chế độ giới hạn sạc (ví dụ dừng ở 80%), nên bật để pin bền hơn khi cắm sạc cả ngày.
- **Sao lưu:** thư mục `C:\EkoFlow\data` chứa cơ sở dữ liệu, tệp tải lên và `vault-master.key`. Mất `vault-master.key` thì không giải mã được các mật khẩu, khóa đã lưu. Hãy chép thư mục này ra ổ khác hoặc bật sao lưu ra ngoài máy chủ (`EKOFLOW_BACKUP_S3_*` trong `ekoflow.env`).
- Khi laptop tắt hoặc mất mạng, mọi người không vào được EkoFlow cho tới khi máy chạy lại.
