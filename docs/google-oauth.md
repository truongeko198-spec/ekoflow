# Hướng dẫn cấu hình Google OAuth 2.0 cho EkoFlow

EkoFlow sử dụng **Google OAuth 2.0 Authorization Code Flow + PKCE** ở phía máy chủ (`GET /api/auth/google/start`, `GET /api/auth/google/callback`, `POST /api/auth/exchange-code`).  
`GOOGLE_CLIENT_SECRET` chỉ nằm trên server, không bao giờ đóng gói vào app Desktop hoặc Mobile.

## 1. Tạo OAuth 2.0 Client trên Google Cloud Console

1. Mở [Google Cloud Console](https://console.cloud.google.com/) → chọn project (hoặc tạo project mới).
2. Vào **APIs & Services → OAuth consent screen**:
   - Chọn **External** (hoặc **Internal** nếu chỉ dùng trong Google Workspace nội bộ).
   - Điền **App name**: `EkoFlow`, **User support email**, **Developer contact email**.
   - Scopes tối thiểu: `openid`, `email`, `profile`.
   - Nếu đang ở trạng thái *Testing*, thêm các email thử nghiệm vào **Test users** (hoặc nhấn **Publish App** khi chạy pilot rộng).
3. Vào **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Name: `EkoFlow Server`
   - **Authorized redirect URIs**:
     - Production / Pilot domain: `https://app.ekotech.io.vn/api/auth/google/callback` (thay bằng domain của bạn)
     - Local development: `http://localhost:3840/api/auth/google/callback`

## 2. Cấu hình biến môi trường trên máy chủ EkoFlow

```env
GOOGLE_CLIENT_ID=1234567890-xxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxxxxxxxxxxxxxxxxxx
EKOFLOW_PUBLIC_URL=https://app.ekotech.io.vn
```

- `EKOFLOW_PUBLIC_URL`: URL công khai của máy chủ (khuyến nghị đặt tường minh khi chạy sau reverse proxy Nginx/Caddy/Cloudflare để `redirect_uri` khớp chính xác với Google Console).
- Nếu thiếu `GOOGLE_CLIENT_ID` hoặc `GOOGLE_CLIENT_SECRET`:
  - `GET /api/auth/providers` trả về `google_configured: false`.
  - Màn hình đăng nhập sẽ tự ẩn nút Google và hiển thị gợi ý cho admin tham khảo tài liệu này.

## 3. Luồng đăng nhập cho Web, Desktop và Android

- **Web / PWA (`platform=web`)**:
  - Chuyển hướng cùng tab tới `/api/auth/google/start?platform=web&return=...`.
  - Callback tạo **mã trao đổi 1 lần (60 giây)** và chuyển hướng về `/...#auth_code=<code>`.
  - Client gọi `POST /api/auth/exchange-code` để nhận session token + đặt cookie `HttpOnly`.
- **Desktop Electron (`platform=desktop`) & Android (`platform=android`)**:
  - App mở trình duyệt mặc định của hệ điều hành tới `/api/auth/google/start?platform=desktop` (hoặc `android`).
  - Google hoàn tất xác thực → `/api/auth/google/callback` chuyển hướng tới `ekoflow://auth?code=<one_time_code>`.
  - Desktop bắt deep link qua `app.setAsDefaultProtocolClient('ekoflow')`; Android bắt qua `<intent-filter>` trong [`client/android-manifest-deeplink.xml`](../client/android-manifest-deeplink.xml).
  - App gọi `POST /api/auth/exchange-code` để nhận session token.

## 4. Khắc phục sự cố thường gặp

- **`redirect_uri_mismatch`**: Kiểm tra `EKOFLOW_PUBLIC_URL` (hoặc header `X-Forwarded-Proto` / `Host` của reverse proxy) khớp 100% với Authorized redirect URIs trong Google Cloud Console.
- **`Access blocked` / lỗi app chưa verify**: Khi consent screen ở chế độ *Testing*, chỉ email có trong danh sách *Test users* mới đăng nhập được.
- **`Email chưa được Google xác minh`**: EkoFlow từ chối `id_token` có `email_verified !== true`.
- **Desktop không mở lại app sau khi nhấn Cho phép**: Đảm bảo app Desktop được cài đặt hoặc chạy với protocol `ekoflow://` đã đăng ký với hệ điều hành.
