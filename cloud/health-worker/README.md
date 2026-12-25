# EkoFlow External Health Monitor (Cloudflare Worker)

Worker chạy miễn phí trên Cloudflare Workers (Cron Trigger `*/5 * * * *`) để giám sát máy chủ thử nghiệm từ bên ngoài:
- Gọi `GET https://<APP_DOMAIN>/api/health` mỗi 5 phút.
- Nếu lỗi **2 lần liên tiếp** → gửi cảnh báo tới Telegram nhóm EkoTech.
- Khi máy chủ sống lại → gửi thông báo phục hồi.
- Cảnh báo thêm nếu `disk.free_pct < 15%` hoặc lần backup gần nhất báo `failed`.

## Triển khai bằng Wrangler

1. Cài Wrangler (hoặc dùng `npx wrangler`):
   ```bash
   npx wrangler login
   ```
2. Tạo KV namespace lưu trạng thái lỗi liên tiếp và dán `id` vào `wrangler.toml`:
   ```bash
   cd cloud/health-worker
   npx wrangler kv namespace create HEALTH_STATE
   ```
3. Cập nhật `HEALTH_URL` trong `wrangler.toml` sang domain của bạn (ví dụ `https://app.ekotech.io.vn/api/health`).
4. Thiết lập secret Telegram:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```
5. Deploy worker:
   ```bash
   npx wrangler deploy
   ```

## Chạy test cục bộ

```bash
node cloud/health-worker/test/worker.test.mjs
```
