# EkoFlow Stack 0đ / tháng cho Startup & Vận hành trên 1 Laptop

Kiến trúc tối ưu chi phí hạ tầng xuống gần như **0 USD/tháng** bằng cách kết hợp các gói miễn phí tốt nhất:

| Thành phần | Nền tảng miễn phí | Vai trò |
|---|---|---|
| **Domain HTTPS + WebSocket + Chống DDoS + CDN Cache `/assets/*`** | **Cloudflare Free + Cloudflare Tunnel (`cloudflared`)** | Không cần mua VPS hay IP tĩnh; chạy thẳng từ laptop hoặc Oracle Cloud Free ARM (`4 vCPU / 24GB RAM`) |
| **Lưu trữ phân tán mã hóa (0đ trên server)** | **Device Mesh (`RS(2,2)` / `RS(4,2)`) trên Laptop & Điện thoại nhân sự + Cloudflare R2 Free (10GB, 0đ egress)** | File được mã hóa AES-256-GCM + chia mảnh về ổ đĩa Laptop (`.ekoshard`) & IndexedDB Điện thoại; R2 Free chỉ làm bộ đệm trung chuyển và tự xả |
| **Họp Video miễn phí (tối đa 5 người, 60 phút)** | **P2P WebRTC + Google/Cloudflare STUN + Cloudflare Calls TURN Free (1.000 GB/tháng)** | Không cần thuê máy chủ LiveKit SFU; tự động tối ưu 720p (2 người) -> 480p (3–5 người) |
| **Quản trị đa Startup từ 1 Laptop EkoTech** | **Platform Ops Console (`/ops`)** | Chẩn đoán 1 chạm, Tái tạo FTS5, Cứu hộ mật khẩu có Audit Log, Xuất JSON Startup, Backup SQLite nóng (`VACUUM INTO`) |

---

## Cách chạy nhanh bằng Docker + Cloudflare Tunnel (0 mở port)

1. Tạo Tunnel miễn phí trên **Cloudflare Zero Trust -> Networks -> Tunnels**, trỏ Public Hostname (VD: `app.tenmiencuaban.vn`) tới `http://localhost:3840`.
2. Tạo file `.env` trong thư mục `deploy/`:

```env
EKOFLOW_DOMAIN=app.tenmiencuaban.vn
EKOFLOW_MASTER_KEY=<64-hex-tu-openssl-rand-hex-32>
EKOFLOW_PLATFORM_OPS_KEY=<ops-secret-cua-ekotech>
CLOUDFLARE_TUNNEL_TOKEN=<token-tu-cloudflare-zero-trust>
```

3. Khởi chạy:

```bash
cd deploy
docker compose -f docker-compose.free-tier.yml up -d --build
```

4. Kiểm tra sao lưu nóng SQLite (`backups/ekoflow-backup-*.db`): bấm **"Backup SQLite ngay"** trong **Cổng Hạ tầng EkoTech (`/ops`)** để lưu an toàn toàn bộ database đang chạy.
