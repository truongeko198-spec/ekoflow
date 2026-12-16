# R32 — Cấu hình đầy đủ, tự kiểm tra hệ thống, triển khai thật

Vai trò: đội code. Làm theo README.md. Chuỗi giao diện mới viết bằng `t()` và thêm key đủ vi/en/zh.

## Điều chỉnh theo R33 (ưu tiên hơn các mục bên dưới nếu mâu thuẫn)
- **Giai đoạn thử nghiệm.** Làm sau R31 Lượt A. Chỉ làm các mục dưới đây; phần còn lại **hoãn**.
- **Làm:**
  - **Mục 2 – Trang chẩn đoán:** thêm các dòng tunnel/Public URL với tới được, mail OTP gửi được, TURN Cloudflare có khoá và relay được, backup gần nhất (R33 B2), ổ SSD/HDD còn trống, SMART, lệch giờ.
  - **Mục 3 – Quên mật khẩu và admin reset:**
    - quên mật khẩu = đăng nhập bằng OTP email (R33 A2) rồi đặt mật khẩu mới;
    - đổi mật khẩu thì thu hồi các phiên khác;
    - admin reset bỏ `123456`: gửi link OTP, hoặc sinh mật khẩu tạm hiện một lần, kèm `must_change_password`.
  - **Mục 5 – AI dịch trung thực:** làm đủ.
  - **Mục 1 – Trung tâm cấu hình, bản gọn:** xem trạng thái các cấu hình env (Google, mail, TURN, backup); Gemini key của công ty (mã hoá, che); SMTP riêng tuỳ chọn; quota công ty.
- **Hoãn:**
  - Caddy/HTTPS tự cấp (Tunnel đã lo);
  - CORS whitelist phức tạp (app chạy cùng origin);
  - VAPID tạo lại;
  - mail OAuth Google/Microsoft riêng;
  - backup (đã làm ở R33 B2).

## Hiện trạng (CEO đã soát)
- **Chỉ cấu hình được bằng env, không có UI:** `GOOGLE_CLIENT_ID` (auth.mjs ~260), VAPID, `EKOFLOW_ICE_SERVERS_JSON`, R2 (`CF_R*`), public URL. Admin không biết đang thiếu gì.
- **Không có "Quên mật khẩu".** Admin reset đặt mật khẩu cố định `123456` (AdminOrgSections ~357).
- **Lưu trữ và backup:**
  - Backup (`performRollingBackup`) chỉ chép DB, không có `uploads`, và nằm cùng ổ dữ liệu.
  - `vault-master.key` không được sao lưu riêng; mất khóa thì không giải mã được mật khẩu mail/TURN/AI.
- **Mạng và proxy:**
  - CORS `origin: true` + `credentials: true` phản chiếu mọi origin.
  - Chưa đặt `trust proxy`, nên sau Caddy không lấy được IP thật (ảnh hưởng chấm công theo IP và rate limit).
  - Chưa có Public Base URL thống nhất; link trong mail, link họp và deep link phụ thuộc origin của request.
- **AI dịch giả khi thiếu khóa:** không có khóa Gemini hoặc API lỗi thì `/api/translate` (index.mjs ~7653) trả từ điển 35 cụm hoặc `[EN] text` mà không báo người dùng.
- **Server không có TLS tích hợp.** Có sẵn `deploy/Caddyfile` + docker-compose.

## Yêu cầu
1. **Trung tâm cấu hình hệ thống** (Admin → Cấu hình hệ thống), gom vào một chỗ, mỗi mục có trạng thái và nút kiểm tra:
   - Public Base URL (bắt buộc khi chạy cho nhiều máy). Mọi link sinh ra (mail, thông báo, link họp, link reset mật khẩu, .ics) dùng URL này.
   - Đăng nhập Google: Client ID (env vẫn được ưu tiên, nhưng UI hiện rõ đang dùng env), hướng dẫn tạo trong Google Console với đúng origin cần khai báo.
   - Mail OAuth Google/Microsoft (client id/secret/tenant).
   - Mail hệ thống (SMTP gửi thư reset mật khẩu, mời họp, nhắc việc): chọn từ tài khoản mail đã có hoặc nhập riêng, có nút **Gửi thư thử**.
   - Push: xem VAPID public key, nút tạo lại (cảnh báo người dùng phải đăng ký lại), nút **Gửi push thử cho tôi**.
   - AI: khóa Gemini, chọn model, nút **Kiểm tra khóa**.
   - Gọi/video: liên kết sang mục TURN/LiveKit của R31.
   - Lưu trữ: đường dẫn dữ liệu, dung lượng trống, quota công ty (áp dụng thật khi upload: vượt quota thì 413 kèm thông báo rõ).
   - Bảo mật: danh sách origin được phép (CORS whitelist; mặc định Public Base URL + app desktop + localhost), bật `trust proxy` khi chạy sau reverse proxy.
   - Mọi secret mã hoá trong DB bằng vault hiện có. Khi đọc lại chỉ hiện `••••` và 4 ký tự cuối.
   - **Hướng dẫn trong app cho mục cần tài khoản Google** (chủ doanh nghiệp tự tạo khoá, khoảng 5 phút):
     - Google Client ID và Gemini API key cần tài khoản Google của chủ doanh nghiệp; CEO không tạo thay được.
     - Mỗi mục có nút "Hướng dẫn" mở panel từng bước, có ảnh hoặc chữ rõ ràng: vào trang nào (console.cloud.google.com, aistudio.google.com), bấm gì, chọn loại "Web application".
     - Panel hiện sẵn các giá trị cần dán vào Google Console (Authorized JavaScript origins, Redirect URI lấy theo Public Base URL hiện tại, có nút copy).
     - Dán khoá vào ô → bấm **Kiểm tra** → báo xanh/đỏ kèm lý do.
     - Đăng nhập Google dùng được với `http://localhost:<port>` khi thử trên máy chủ; dùng cho máy khác thì cần HTTPS + domain. Panel phải nói rõ điều này.
2. **Trang Tự kiểm tra hệ thống** (Admin → Chẩn đoán)
   - Chạy một lần ra bảng xanh/vàng/đỏ, mỗi dòng có câu hướng dẫn sửa:
     - đang chạy HTTPS hay không, Public URL có truy cập được không;
     - SMTP gửi được không, IMAP đăng nhập được không;
     - TURN có relay không (dùng phép thử của R31);
     - push tới chính mình;
     - Google Client ID đúng định dạng và origin hiện tại có khớp không;
     - khóa AI hợp lệ không;
     - dung lượng ổ đĩa, lần backup gần nhất và kích thước, WebSocket hoạt động;
     - giờ hệ thống lệch bao nhiêu so với NTP/HTTP Date (lệch giờ làm hỏng TOTP và chấm công).
   - Xuất được báo cáo dạng text để gửi hỗ trợ (không kèm secret).
3. **Quên mật khẩu và reset an toàn**
   - Màn đăng nhập có link "Quên mật khẩu": nhập email, gửi link có token (một lần, hết hạn 30 phút, lưu dạng hash). Luôn trả cùng một thông báo dù email có tồn tại hay không. Rate limit theo IP và theo email.
   - Đổi mật khẩu xong thì thu hồi mọi phiên khác và gửi mail báo.
   - Admin reset: bỏ `123456`. Sinh mật khẩu tạm ngẫu nhiên hiển thị một lần, hoặc gửi link reset; bắt đổi mật khẩu khi đăng nhập (`must_change_password` có từ R22).
   - Chưa cấu hình mail hệ thống thì màn quên mật khẩu báo "Liên hệ quản trị viên".
4. **Backup thật**
   - Gồm DB (SQLite backup API, nhất quán khi đang ghi) + `uploads` (gồm recordings) + file cấu hình. Đóng gói theo ngày, có lịch (mặc định 02:00 giờ VN) và số bản giữ lại.
   - Đích lưu: thư mục khác (NAS/ổ khác) và/hoặc Cloudflare R2 (dùng cấu hình R2 có sẵn; kiểm tra upload thật).
   - Khóa vault: nút "Tải khóa khôi phục" cho admin (có cảnh báo cất giữ). Không đưa khóa vào cùng gói backup với dữ liệu nếu không mã hoá bằng mật khẩu admin.
   - Có nút **Thử khôi phục**: giải nén ra thư mục tạm, mở DB kiểm tra `integrity_check`, báo số bảng/bản ghi/file. Có tài liệu khôi phục `docs/restore.md`.
5. **AI dịch trung thực**
   - Không có khóa hoặc API lỗi: trả lỗi rõ ("Chưa cấu hình AI" / "Dịch vụ AI lỗi: …") và UI báo cho người dùng. Không trả `[EN] text` hay từ điển như bản dịch thật.
   - Từ điển cũ chỉ dùng khi admin bật rõ "chế độ từ điển nội bộ", và nhãn hiển thị phải ghi đúng nguồn.
   - Dịch hỗ trợ đích vi/en/zh, mặc định là ngôn ngữ của người dùng (R30).
6. **Triển khai HTTPS**
   - Cập nhật `deploy/Caddyfile` + docker-compose: domain thật (Let's Encrypt), và chế độ LAN dùng `tls internal` (Caddy tự cấp CA nội bộ) kèm hướng dẫn cài CA lên máy nhân viên.
   - Server đặt `app.set('trust proxy', ...)` theo cấu hình.
   - Viết `docs/deploy.md` ngắn gọn từng bước: máy chủ, domain/LAN, Caddy, coturn, biến env tối thiểu, mở cổng, cập nhật phiên bản.
   - App desktop cài trên máy nhân viên phải trỏ được tới server công ty (đã có `?server=`/QR): kiểm tra luồng này trong app 3.x và ghi rõ cách làm trong tài liệu.

## Nghiệm thu
- `server/test-r32-config.mjs` phải kiểm:
  - lưu/đọc cấu hình mã hoá và che secret; env ghi đè được báo lại;
  - Public Base URL được dùng trong link reset và link họp;
  - quên mật khẩu (token một lần, hết hạn, không lộ email có tồn tại hay không, rate limit, thu hồi phiên);
  - admin reset không còn `123456`;
  - CORS chặn origin lạ và cho origin whitelist;
  - `trust proxy` lấy đúng IP từ X-Forwarded-For chỉ khi bật;
  - quota upload 413;
  - backup tạo gói có DB + uploads, thử khôi phục pass;
  - `/api/translate` không có khóa thì trả lỗi, không trả bản dịch giả;
  - endpoint chẩn đoán trả đủ các mục.
- Chạy toàn bộ test + `npm run build` + `build:ops`. Ghi "Kết quả".

## Kết quả
(đội code điền)
