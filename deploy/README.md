# EkoFlow VPS Production Deployment (Docker + Caddy HTTPS + coturn WebRTC)

Chạy trên một laptop Windows qua Cloudflare Tunnel thay vì VPS: xem `docs/windows-laptop-host.md`.

Stack chạy hoàn chỉnh gồm 3 dịch vụ:
1. **ekoflow** (Node 24 + SQLite FTS5 + WebSocket Yjs CRDT + API + Vite SPA/PWA)
2. **caddy** (Reverse proxy tự động cấp SSL/TLS Let's Encrypt HTTPS + HTTP/2 + WebSocket upgrade)
3. **coturn** (TURN/STUN relay cho cuộc họp WebRTC vượt NAT/4G/Firewall doanh nghiệp)
4. **livekit** (tùy chọn, profile `sfu`): máy chủ SFU mã nguồn mở cho cuộc họp trên 5 người

## 1. Chuẩn bị biến môi trường

Tạo file `.env` ngay trong thư mục `deploy/` (hoặc export ra shell):

```env
EKOFLOW_DOMAIN=app.ekotech.io.vn
TURN_PUBLIC_IP=203.0.113.10
EKOFLOW_MASTER_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
EKOFLOW_TURN_USER=ekoflow-turn
EKOFLOW_TURN_PASS=doi-mat-khau-turn-manh-o-day
EKOFLOW_PLATFORM_OPS_KEY=doi-ops-key-o-day
```

Sinh nhanh `EKOFLOW_MASTER_KEY` 64 ký tự hex:

```bash
openssl rand -hex 32
```

## 2. Mở port Firewall VPS

- TCP `80`, `443` (HTTPS + WebSocket `/ws`)
- TCP/UDP `3478`, TCP `5349` (STUN/TURN)
- UDP `49152-49252` (WebRTC media relay ports)

## 3. Khởi chạy

```bash
cd deploy
docker compose up -d --build
```

Kiểm tra trạng thái & logs:

```bash
docker compose ps
docker compose logs -f ekoflow
```

## 4. Cấu hình nâng cao trong Admin Console

Sau khi đăng nhập tài khoản **Quản trị viên (Admin)**, vào **Quản trị -> Cài đặt tổ chức -> Máy chủ Video WebRTC (TURN / LiveKit SFU)** để cập nhật trực tiếp TURN URL / LiveKit SFU URL (khẩu lệnh TURN được mã hóa AES-256-GCM trước khi lưu vào SQLite).

## 5. Họp video trên 5 người (LiveKit SFU, tự host, miễn phí)

Không có SFU, mỗi người gửi hình cho từng người khác nên phòng họp giới hạn 5 người.
Khi bật SFU, mỗi người chỉ gửi một luồng lên máy chủ và giới hạn theo gói (10/25/50 người).

1. Thêm vào `.env`:

```env
LIVEKIT_API_KEY=ekoflow
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
EKOFLOW_LIVEKIT_URL=https://app.ekotech.io.vn/sfu
```

2. Mở thêm port: TCP `7881`, UDP `50000-50400`.
3. Chạy kèm SFU:

```bash
docker compose --profile sfu up -d --build
```

LiveKit chỉ nghe ở `127.0.0.1:7880`; Caddy chuyển `wss://<domain>/sfu` vào đó.
Cũng có thể nhập URL, API key và API secret trong **Platform Ops -> Máy chủ Video WebRTC** thay cho biến môi trường (secret được mã hóa trước khi lưu).
Nếu SFU không kết nối được, app tự quay về kết nối trực tiếp tối đa 5 người.
