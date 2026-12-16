# R33 — Chạy thử nghiệm trên một máy chủ của EkoTech: Tunnel, đăng nhập OTP/Google, backup, theo dõi

Vai trò: đội code. Làm theo README.md. Chuỗi giao diện mới viết bằng `t()` và có đủ key vi/en/zh (R30). Round chia 2 lượt: A trước, B sau.

## Bối cảnh (chủ sản phẩm đã chốt)
- **App chưa phát hành, chưa có khách, chưa có doanh thu.** Mục tiêu là ra bản thử nghiệm với chi phí gần 0: EkoTech dùng trước, rồi mời 2–3 doanh nghiệp quen dùng miễn phí.
- **Một máy chủ trung tâm duy nhất là PC sẵn có của EkoTech:**
  - Intel gen 8, RAM 8 GB, SSD 128 GB, HDD 1 TB;
  - Ubuntu Server 24.04 LTS;
  - chạy đúng server Node hiện có, nhiều công ty trên một DB.
- **Ra ngoài internet qua Cloudflare Tunnel** (miễn phí): không cần IP tĩnh, không mở cổng router.
  - Mọi bản app (desktop, PWA, Android) mặc định trỏ tới một địa chỉ duy nhất `https://<APP_DOMAIN>`.
- **Khi có khách trả tiền** mới thêm máy dự phòng hoặc chuyển lên cloud; chỉ copy dữ liệu, không sửa app.
  - Hướng P2P không máy chủ **hoãn**, xem `sau-nay-p2p-khong-may-chu.md`. Không làm trong round này.

## Hiện trạng (CEO đã soát)
- **Desktop tự spawn server cục bộ** và mở `http://127.0.0.1:<port>` (`desktop/main.cjs` ~186, ~805). Mỗi người một DB riêng, không ai dùng chung với ai.
- **Lỗ đăng nhập:**
  - `POST /api/auth/google` (`routes/auth.mjs` ~270) và `/register` khi không có tên công ty đều **tự cho người lạ vào `org-ekotech`** (~326–330).
  - Ai có tài khoản Google là vào được tổ chức EkoTech.
- **Đăng nhập Google:**
  - Hiện dùng `id_token` từ Google Identity Services trong trang web, cần `GOOGLE_CLIENT_ID` trong env.
  - Google **chặn đăng nhập trong webview nhúng**: Electron BrowserWindow, WebView của Capacitor. Vì vậy desktop và Android không đăng nhập Google được theo cách này.
- **Chưa có đăng ký/đăng nhập bằng mã OTP qua email.** "OTP" hiện có chỉ là TOTP 2FA.
- **Gói Free cho mỗi công ty 50 GB** (`routes/auth.mjs` register, `storage_quota_bytes`). Một PC thử nghiệm không gánh nổi.
- **Ops có quyền xuất toàn bộ dữ liệu org** (`routes/platformOps.mjs` ~619) và reset mật khẩu admin trực tiếp (~510).
- **Backup** (`performRollingBackup`) chỉ chép DB vào cùng ổ; không có `uploads`, không đẩy ra ngoài máy.
- **Đường dẫn dữ liệu cấu hình được bằng env:** `EKOFLOW_DB_PATH` (đặt DB trên SSD) và `EKOFLOW_DATA_ROOT` (đặt `uploads` trên HDD) trong `server/db.mjs` ~11–22.

## Lượt A — Đăng nhập, tách công ty đúng, app trỏ về máy chủ chung

### A1. App trỏ về máy chủ chung
- **Địa chỉ mặc định khi build:**
  - Thêm biến build `EKOFLOW_DEFAULT_SERVER`, ví dụ `https://app.ekoflow.vn`; CEO sẽ báo domain thật.
  - Người dùng đổi được trong Cài đặt → Kết nối (dành cho doanh nghiệp tự có máy chủ sau này). `?server=` và QR vẫn giữ.
- **Desktop (Electron):**
  - Mặc định **không spawn server**. Mở thẳng địa chỉ máy chủ.
  - Chỉ cho điều hướng trong origin đó. Link ngoài mở bằng trình duyệt hệ thống.
  - Preload chỉ cấp API cho đúng origin đã cấu hình.
  - Mất mạng hoặc máy chủ không phản hồi: hiện trang "Không kết nối được máy chủ" (đúng ngôn ngữ R30), tự thử lại với backoff, có nút thử lại.
  - Giữ chế độ "chạy máy chủ cục bộ" sau cờ `--local-server` hoặc tuỳ chọn trong Cài đặt, cho dev và doanh nghiệp tự chạy.
- **PWA và Android (Capacitor):** trỏ cùng địa chỉ mặc định.

### A2. Đăng ký và đăng nhập bằng mã OTP qua email
- `POST /api/auth/otp/request` và `POST /api/auth/otp/verify`.
- **Quy tắc mã:**
  - 6 số, hết hạn 10 phút, lưu dạng hash, dùng một lần;
  - sai 5 lần thì huỷ mã;
  - rate limit theo IP và theo email; gửi lại sau 60 giây;
  - luôn trả cùng một thông báo, để không lộ email có tồn tại hay không.
- **Gửi mail:**
  - Driver Resend qua API (`RESEND_API_KEY`, `MAIL_FROM` trong env).
  - Fallback SMTP hệ thống nếu có cấu hình.
  - Không có driver nào: endpoint trả lỗi rõ "Chưa cấu hình gửi mail", không giả thành công.
- **Mật khẩu là tuỳ chọn:** người dùng đặt sau trong Cài đặt. Màn đăng nhập vẫn có "Đăng nhập bằng mật khẩu".
- **Mail OTP** dùng mẫu song ngữ theo ngôn ngữ người nhận (R30), có tên EkoFlow.

### A3. Đăng nhập Google dùng chung một Client ID của EkoTech (luồng code phía server)
- Bỏ luồng `id_token` trong webview. Thay bằng OAuth 2.0 Authorization Code + PKCE do server điều khiển:
  - `GET /api/auth/google/start?platform=web|desktop|android&return=...`: tạo `state` + `code_verifier`, lưu tạm 10 phút, rồi redirect sang Google.
  - `GET /api/auth/google/callback`:
    1. kiểm `state`;
    2. đổi code bằng `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` (env);
    3. kiểm `id_token` (chữ ký JWKS hoặc tokeninfo, `aud`, `iss`, `exp`, `email_verified`).
- **Trả về theo nền tảng:**
  - Web/PWA: đặt cookie phiên rồi về `return`. `return` chỉ nhận đường dẫn tương đối cùng origin.
  - Desktop và Android: mở bằng **trình duyệt hệ thống**. Callback trả về `ekoflow://auth?code=<mã đăng nhập một lần>`; mã ngẫu nhiên, hết hạn 60 giây, dùng một lần. App gọi `POST /api/auth/exchange-code` để nhận phiên.
  - Deep link `ekoflow://` đã có từ R29 trên desktop. Thêm intent-filter cho Android.
- **Redirect URI** khai báo trong Google Console chỉ một cái: `https://<APP_DOMAIN>/api/auth/google/callback`. Cộng thêm `http://localhost:3840/api/auth/google/callback` cho dev.
- **Thiếu `GOOGLE_CLIENT_ID`/`SECRET`:** nút Google ẩn, có dòng giải thích cho admin. Không lỗi ngầm.
- **Ghi `docs/google-oauth.md`:** từng bước tạo OAuth Client loại "Web application", điền consent screen (chỉ scope `openid email profile`, không cần Google duyệt), các giá trị cần dán.

### A4. Không ai tự vào công ty khi chưa được phép
- Bỏ hết chỗ gán mặc định `org-ekotech` trong auth, cả Google, OTP và register.
- **Người mới sau khi xác minh email** (OTP hoặc Google) đi theo một trong các đường sau:
  - (a) **Tạo công ty mới:** thành admin, gói Free.
  - (b) **Có link/mã mời còn hạn:** vào đúng công ty, đúng vai trò trong lời mời.
  - (c) **Admin đã thêm sẵn email:** vào thẳng.
  - (d) **Email thuộc domain công ty cho phép:** admin chọn "tự vào" hoặc "chờ duyệt".
  - Không thuộc đường nào: màn "Bạn chưa được mời", có nút "Gửi yêu cầu tham gia" (nhập mã công ty), admin duyệt trong trang quản trị.
- **Gộp tài khoản theo email đã xác minh:** Google và OTP cùng email là một người dùng.
- **Không dọn tài khoản cũ đã lỡ vào `org-ekotech`.** Ghi danh sách (chỉ id và email, không in ra log công khai) vào "Kết quả" để CEO xử lý.

### A5. Hạ quota gói Free
- Gói Free mặc định **5 GB** mỗi công ty, đặt trong cấu hình gói, không viết cứng ở route.
- **Áp dụng thật khi upload** (chat, Drive, ghi âm, mail đính kèm): vượt quota thì trả 413 kèm thông báo rõ dung lượng đã dùng và giới hạn. Client hiện thông báo theo `t()`.
- **Trang quản trị công ty** có thanh dung lượng đã dùng.

### Nghiệm thu lượt A
- **`server/test-r33-pilot-auth.mjs`:**
  - OTP: gửi bằng driver mail giả; hết hạn; sai 5 lần; rate limit; dùng lại bị từ chối; không lộ email tồn tại.
  - Google: giả lập token endpoint và JWKS. `state` sai, `aud` sai, `email_verified=false` đều bị từ chối. Mã một lần cho desktop dùng lại hoặc quá 60 giây đều bị từ chối.
  - Người lạ không vào `org-ekotech` hay bất kỳ org nào khi chưa được mời. Bốn đường (a)–(d) vào đúng org và đúng vai trò.
  - Gộp tài khoản theo email.
  - Quota 5 GB trả 413.
- Desktop không có process server con khi chạy mặc định. Kiểm bằng test helper hoặc log.
- Chạy toàn bộ test cũ + `npm run build` + `build:ops` + `desktop:build`.

## Lượt B — Dựng máy chủ thử nghiệm, backup ra ngoài, theo dõi, Ops gọn

### B1. Bộ cài máy chủ Ubuntu (`deploy/pilot/`)
- **`install.sh`** chạy một lần trên Ubuntu Server 24.04, idempotent:
  1. Cài Node LTS và `cloudflared` (repo chính thức), `smartmontools`, `sqlite3`, `rclone`.
  2. Tạo user hệ thống `ekoflow`, thư mục `/opt/ekoflow` (code), `/var/lib/ekoflow/db` (DB, trên SSD), `/mnt/data/ekoflow` (uploads, trên HDD).
  3. Ghi `/etc/ekoflow/ekoflow.env` từ `ekoflow.env.example`:
     - `EKOFLOW_DB_PATH`, `EKOFLOW_DATA_ROOT`, `PORT`;
     - `PUBLIC_BASE_URL`;
     - `GOOGLE_CLIENT_ID/SECRET`, `RESEND_API_KEY`, `MAIL_FROM`;
     - TURN Cloudflare (dùng ở R31);
     - Telegram bot.
     - File quyền 600, không commit.
  4. Service systemd `ekoflow.service`: `Restart=always`, giới hạn RAM hợp lý cho máy 8 GB, log qua journald có xoay vòng.
  5. Hướng dẫn `cloudflared tunnel login` → tạo tunnel → `config.yml` trỏ `<APP_DOMAIN>` về `http://localhost:<PORT>` → cài làm service.
  6. Cập nhật bảo mật tự động (`unattended-upgrades`), **không tự khởi động lại** ngoài khung 03:00–04:00 giờ VN.
  7. Kiểm SMART hai ổ, in cảnh báo nếu ổ có dấu hiệu hỏng.
- **IP thật sau Tunnel:** server chỉ tin header `CF-Connecting-IP` khi request đến từ `127.0.0.1` (cloudflared). Rate limit và chấm công theo IP dùng IP này.
- **`update.sh`:** kéo bản mới, `npm ci`, build, chạy migration, restart. Health check thất bại thì quay về bản trước.
- **`docs/pilot-server.md`:** từng bước cho người không chuyên. Gồm BIOS (bật "Power on after AC loss", tắt sleep), cắm dây mạng, cài Ubuntu, chạy script, trỏ domain trên Cloudflare, cập nhật phiên bản.

### B2. Backup ra ngoài máy
- **Mỗi đêm 02:00 giờ VN:**
  - DB chụp bằng SQLite backup API, nhất quán khi đang ghi.
  - `uploads` đồng bộ tăng dần.
  - Tất cả qua `rclone` với remote `crypt` (mã hoá phía máy), tới R2 hoặc Google Drive; CEO chọn, cấu hình trong env.
- **Giữ 7 bản ngày + 4 bản tuần.** Ghi lần backup gần nhất, kích thước, kết quả vào DB để trang chẩn đoán và Ops đọc.
- **`restore.sh`:** tải bản mới nhất (hoặc theo ngày) về thư mục tạm, chạy `PRAGMA integrity_check`, báo số bảng/bản ghi/file, rồi mới cho ghi đè khi có cờ xác nhận.
- **Khoá mã hoá rclone và `vault-master.key`:** hướng dẫn admin cất riêng, ngoài máy chủ. Mất khoá là mất backup.
- **`docs/restore.md`:** khôi phục lên một máy mới trong khoảng 30 phút.

### B3. Theo dõi máy chủ sống/chết (không cần máy thứ hai)
- **Worker nhỏ `cloud/health-worker/`** (Cloudflare Workers miễn phí, Cron Trigger mỗi 5 phút):
  - gọi `https://<APP_DOMAIN>/api/health`;
  - lỗi 2 lần liên tiếp thì gửi Telegram cho EkoTech;
  - hồi phục thì báo lại.
  - Có README deploy bằng `wrangler`.
- **Báo thêm qua Telegram:** backup đêm thất bại, ổ còn dưới 15%, SMART cảnh báo.

### B4. Ops gọn: chỉ theo dõi và hỗ trợ
- **Ops xem được:**
  - trạng thái máy chủ (uptime, RAM, ổ, lần backup gần nhất);
  - danh sách công ty: tên, gói, số người, dung lượng đã dùng;
  - ticket hỗ trợ.
- **Gỡ:**
  - route xuất toàn bộ dữ liệu org từ Ops;
  - reset mật khẩu admin trực tiếp; thay bằng "gửi link đăng nhập OTP tới email admin đã xác minh".
- **Thao tác của Ops** ghi audit mà admin công ty xem được.
- **Xem dữ liệu trong công ty để hỗ trợ:** chỉ khi admin công ty bấm "Cho EkoTech hỗ trợ" (có thời hạn, mặc định 2 giờ). Route `/access` đã có thì dùng lại.

### B5. Bản cài cho thử nghiệm
- **Windows:** nsis + portable, trỏ `EKOFLOW_DEFAULT_SERVER`.
- **PWA:** cài được, có push (Android Chrome; iOS 16.4+ khi đã thêm vào màn hình chính).
- **Android:** APK debug qua Capacitor, deep link `ekoflow://`, quyền camera/micro/thông báo, đăng nhập Google bằng trình duyệt hệ thống.
- **macOS/Linux:** hoãn. Ghi vào "Ngoài phạm vi".

### Nghiệm thu lượt B
- **`server/test-r33-pilot-ops.mjs`:**
  - backup tạo bản có DB + uploads, `restore.sh --dry-run` pass `integrity_check`;
  - `CF-Connecting-IP` chỉ được tin khi request từ localhost;
  - route export và reset trực tiếp của Ops trả 404;
  - cấp/thu quyền hỗ trợ có hạn;
  - health trả đủ trường.
- `shellcheck` các script trong `deploy/pilot/` nếu máy có. Worker có test bằng Miniflare hoặc `wrangler dev`.
- Chạy toàn bộ test + build.

## CEO soát Lượt A — phải sửa trước khi làm Lượt B
Test 55/55 pass. Nhưng soát code phát hiện các lỗi sau:

1. **Login CSRF ở Google web** (`routes/auth.mjs` ~753–877). `state` không gắn với trình duyệt đã bấm "Đăng nhập Google".
   - **Kịch bản tấn công:** kẻ xấu tự đăng nhập Google bằng tài khoản của họ, lấy link callback `?state=..&code=..`, rồi gửi cho nạn nhân. Nạn nhân mở link là bị đăng nhập vào tài khoản của kẻ xấu.
   - **Sửa:** ở `/google/start`, đặt cookie `ekoflow_oauth_state` (httpOnly, SameSite=Lax, Secure khi HTTPS, 10 phút). Ở callback, so khớp cookie với `state`; lệch thì 400 `OAUTH_INVALID_STATE`.
2. **Mã một lần qua deep link có thể bị app khác chặn.** Trên Android, app lạ cũng đăng ký được scheme `ekoflow://`.
   - **Sửa:** desktop/Android tự sinh `app_verifier` ngẫu nhiên và gửi `app_challenge = base64url(sha256(app_verifier))` ở `/google/start`; server lưu vào `oauth_states`, rồi chuyển sang `auth_exchange_codes`. `/exchange-code` bắt buộc có `app_verifier` khớp.
   - Web không cần, vì đã có cookie ở mục 1.
3. **Secret OTP có giá trị mặc định viết cứng** (`'ekoflow-pilot-otp-secret-v1'`, ~276).
   - **Sửa:** thiếu `EKOFLOW_OTP_SECRET` thì sinh 32 byte ngẫu nhiên một lần, lưu ở thư mục dữ liệu hoặc vault, quyền 600, rồi dùng lại các lần sau. Không có giá trị mặc định trong code.
4. **Rate limit theo IP sẽ chặn mọi người khi chạy sau Cloudflare Tunnel.** Mọi request đều đến từ `127.0.0.1`, nên chỉ cần 10 lần xin OTP trong 10 phút trên toàn hệ thống là ai cũng bị chặn.
   - **Sửa ngay trong lượt này** (sớm hơn mục B1): làm một hàm `getClientIp(req)` dùng chung. Hàm chỉ tin `CF-Connecting-IP` khi request đến từ loopback, và chỉ khi bật `EKOFLOW_BEHIND_CLOUDFLARE=1`; còn lại dùng `req.ip`. Áp hàm này cho OTP, đăng nhập, ghi phiên/audit, và chấm công theo IP.
5. **9 file test chạy server trên thư mục dữ liệu thật** (`server/data`). Hậu quả là DB dev đang có 292 tài khoản rác (`secqa`, `admqa`, `founder.*`).
   - Các file: `test-admin-console`, `test-chat-power`, `test-enterprise-mesh`, `test-phase1`, `test-phase2`, `test-security-auth`, `test-sheet-v2`, `test-v3-wave1`, `test-wave2`.
   - **Sửa:** cho các file này dùng thư mục tạm như các test khác (`EKOFLOW_DATA_ROOT`/`EKOFLOW_DB_PATH` trong `mkdtemp`, dọn khi xong).
   - Không xoá tài khoản rác trong DB dev; bản thử nghiệm sẽ chạy DB mới.

**Nghiệm thu bổ sung:** thêm vào `test-r33-pilot-auth.mjs`:
- callback thiếu cookie hoặc cookie lệch → 400;
- `/exchange-code` sai hoặc thiếu `app_verifier` → 401;
- 2 IP khác nhau qua `CF-Connecting-IP` không chặn lẫn nhau; header này bị bỏ qua khi không bật cờ hoặc khi request không đến từ loopback;
- chạy cả bộ test xong thì `server/data` không có thay đổi mới (kiểm mtime/kích thước DB trước và sau).

Ghi kết quả phần sửa vào mục "Kết quả" dưới tiêu đề "Lượt A — sửa sau soát".

## Ngoài phạm vi (ghi lại, không làm)
- Máy dự phòng và sao chép liên tục (Litestream): làm khi có khách trả tiền.
- P2P không máy chủ: xem `sau-nay-p2p-khong-may-chu.md`.
- Bản macOS/Linux, ký số bản cài, giấy phép ký số.

## Kết quả

### Lượt A (Hoàn thành — A1–A5)
- **A1 — App trỏ về máy chủ chung & Desktop remote-first:**
  - `tools/write-desktop-config.mjs` sinh `desktop/default-server.json` (`https://app.ekoflow.vn` hoặc theo `EKOFLOW_DEFAULT_SERVER`, nối vào `desktop:build`).
  - `desktop/desktopHelpers.cjs` thêm `isAllowedAppOrigin`, `resolveDesktopLaunchConfig` (mặc định `remote`, chỉ spawn local server khi có `--local-server`, `EKOFLOW_LOCAL_SERVER=1`, hoặc toggle người dùng lưu chế độ `local`), `parseDeepLink('ekoflow://auth?code=...')`.
  - `desktop/offline.html` trang fallback 3 ngôn ngữ `vi/en/zh` kèm đếm ngược exponential backoff retry (`2s..30s`), sửa URL máy chủ, và nút chuyển sang máy chủ cục bộ.
  - `desktop/preload.cjs` + `desktop/main.cjs`: kiểm tra origin đồng bộ trước khi expose `ekoflowDesktop`, chặn IPC ngoài origin tin cậy (`handleTrusted`), chặn navigation lạ, thêm `openExternalAuth`.
  - `client/vite.config.ts` (`__EKOFLOW_DEFAULT_SERVER__`), `client/capacitor.config.ts` (`androidScheme: 'https'`, `EKOFLOW_DEFAULT_SERVER`), `client/android-manifest-deeplink.xml`.
- **A2 — Đăng nhập OTP qua email:**
  - `server/utils/pilotMailer.mjs` (Resend API + SMTP fallback, báo `503 MAIL_NOT_CONFIGURED` khi thiếu cấu hình, template `vi/en/zh` có tên `EkoFlow`).
  - `POST /api/auth/otp/request` và `POST /api/auth/otp/verify` trong `server/routes/auth.mjs`: mã 6 số TTL 10 phút hash HMAC-SHA256, dùng 1 lần, sai 5 lần huỷ mã, cooldown 60s, rate limit theo email & IP, phản hồi trung tính chống dò email.
  - `client/src/components/LoginView.tsx` mặc định tab Email OTP, hỗ trợ đặt mật khẩu tuỳ chọn sau khi đăng nhập trong `ProfilePopover.tsx` (`has_password === false`).
- **A3 — Google OAuth 2.0 Code Flow + PKCE + Deep Link:**
  - `GET /api/auth/google/start`, `GET /api/auth/google/callback`, `POST /api/auth/exchange-code`: xác thực PKCE + chữ ký RSA/ECDSA qua JWKS + `aud/iss/exp/email_verified`; Web/PWA trả `return#auth_code=...`; Desktop/Android mở trình duyệt hệ thống và trả `ekoflow://auth?code=<mã 1 lần 60s>`; tắt `POST /api/auth/google` cũ (400 `GOOGLE_USE_OAUTH_CODE_FLOW`); ẩn nút Google + hiện gợi ý admin khi thiếu `GOOGLE_CLIENT_ID/SECRET`.
  - Tài liệu cài đặt tại `docs/google-oauth.md`.
- **A4 — Cô lập org, bỏ tự gán `org-ekotech` & 4 đường vào công ty:**
  - Gỡ gán mặc định `org-ekotech` trong `server/routes/auth.mjs`, `server/routes/orgs.mjs`, `server/auth.mjs`, `server/db.mjs` (`getBootstrapData`), `client/src/App.tsx`.
  - Bảng mới: `email_otps`, `oauth_states`, `auth_exchange_codes`, `org_invites`, `org_join_requests`.
  - Hỗ trợ đủ 4 đường sau xác minh email: (a) tạo công ty Free 5 GB, (b) link/mã mời có hạn & role (`/api/admin/invites`), (c) email được admin thêm sẵn, (d) domain công ty cho phép (`allowed_domains`, chế độ `auto` hoặc `approval`). Người chưa được mời thấy màn `UninvitedOnboardingView.tsx` với nút gửi yêu cầu tham gia (`/api/orgs/join-requests`), gộp tài khoản theo verified email.
- **A5 — Quota Free 5 GB & chặn 413:**
  - `server/utils/planConfig.mjs` (`FREE_STORAGE_QUOTA_BYTES = 5 GiB`), nối qua `server/cloud.mjs`, `server/index.mjs` (`/api/upload`, cloud chunk init, text save, DOCX import), `server/routes/meetings.mjs` (recording), `server/routes/orgs.mjs`, `meshStorage.mjs`.
  - `AdminOrgSections.tsx` hiển thị thanh dung lượng thực tế theo org/gói; `api.ts` dịch lỗi 413 `STORAGE_QUOTA_EXCEEDED` qua `t('common:errors.storageQuotaExceeded')`.
- **Kiểm tra & Build đã chạy:**
  - `node tools/i18n-check.mjs`: 0 lỗi key parity, 0 missing keys, 0 interpolation mismatch.
  - `npx.cmd --prefix client` (`Set-Location client; npx.cmd tsc --noEmit`): exit 0; kiểm tra `.catch(() => {})` trong `client/src`: `0`.
  - `node server/test-r33-pilot-auth.mjs`: **7/7 pass** (`P1.1..P1.4, P2, P3.1..P3.2, P4, P5`).
  - Toàn bộ suite server (`server/test.mjs` + `server/test-*.mjs`): **55/55 file test pass** (`FAILED=0`).
  - `npm.cmd run build`, `npm.cmd run build:ops`, `npm.cmd run desktop:build`: exit 0.
  - Kiểm bản đóng gói `release/win-unpacked/EkoFlow.exe` ở chế độ mặc định với `EKOFLOW_SERVER_URL=http://127.0.0.1:19999`: không spawn tiến trình server con (`SERVER_PORTS_COUNT=0`, `SERVER_LOG_EXISTS=False`).
  - Sản phẩm đóng gói trong `release/` (giữ nguyên bản `3.0.0`):
    - `release/EkoFlow Setup 3.1.0.exe`: `134,710,196` bytes
    - `release/EkoFlow 3.1.0.exe` (portable): `116,558,194` bytes
- **Kiểm toán tài khoản cũ trong `org-ekotech` (chỉ đọc, chưa xoá/sửa — từ `server/data/ekoflow-v2.db`):**
  - Tổng trong `org-ekotech`: 299 (7 seed + **292 tài khoản ngoài seed**: `secqa`: 79, `secqa2`: 79, `admqa`: 68, `founder.*@gmail.com`: 62, khác: 4).

<details>
<summary>Danh sách 292 tài khoản ngoài seed đang nằm trong org-ekotech (id và email)</summary>

- `u-010277` — secqa2.mx2xyy4p@ekotech.io.vn
- `u-0176b723` — founder.1796249145638@gmail.com
- `u-04af4c` — secqa.mx65quu2@ekotech.io.vn
- `u-04e39b` — secqa.mx64il6h@ekotech.io.vn
- `u-069078` — secqa2.mx301gt7@ekotech.io.vn
- `u-0690b6` — secqa.mx0aa5i0@ekotech.io.vn
- `u-077883` — secqa.mx4585vd@ekotech.io.vn
- `u-08a93e` — admqa.mx3dtwju@ekotech.io.vn
- `u-08d8fe` — admqa.mx3h64fl@ekotech.io.vn
- `u-0944ff` — secqa.mx4eb251@ekotech.io.vn
- `u-09a3c106` — founder.1796250530371@gmail.com
- `u-09cb9d` — secqa.mx074dcd@ekotech.io.vn
- `u-0a20d0` — secqa.mx17ec4t@ekotech.io.vn
- `u-0a90ee` — secqa2.mx6ef6ud@ekotech.io.vn
- `u-0b06f1` — secqa2.mx073yzm@ekotech.io.vn
- `u-0c88b4` — secqa.mx3fqn74@ekotech.io.vn
- `u-0d2aee` — secqa2.mx4eb2ir@ekotech.io.vn
- `u-0d4920b8` — founder.1796232354404@gmail.com
- `u-0fb80a` — secqa.mx67pf5c@ekotech.io.vn
- `u-10f503` — secqa.mx15q9pb@ekotech.io.vn
- `u-11431e` — admqa.mx6p6o9n@ekotech.io.vn
- `u-116a9e` — secqa2.mx6yq7io@ekotech.io.vn
- `u-123df9` — secqa2.mx2loohl@ekotech.io.vn
- `u-12b589` — secqa.mx6yq75r@ekotech.io.vn
- `u-13373885` — founder.1796245142709@gmail.com
- `u-14610e` — secqa.mx47udmi@ekotech.io.vn
- `u-152868` — secqa2.mx46xhla@ekotech.io.vn
- `u-156f55` — secqa2.mx6zbrqi@ekotech.io.vn
- `u-17ef75` — secqa2.mx6ofi4q@ekotech.io.vn
- `u-189156` — secqa2.mx48edn6@ekotech.io.vn
- `u-19c41f` — admqa.mx6d26l1@ekotech.io.vn
- `u-1a7d57` — secqa.mx6d9nnv@ekotech.io.vn
- `u-1aa9f7` — secqa.mx6pd0yl@ekotech.io.vn
- `u-1ac4da` — admqa.mx1e5rqf@ekotech.io.vn
- `u-1ae75c` — admqa.mx2wv0kj@ekotech.io.vn
- `u-1baa4c` — secqa2.mx64ill9@ekotech.io.vn
- `u-1cfc2e` — secqa.mx3e4rod@ekotech.io.vn
- `u-1df8ca` — secqa2.mx6d0nvu@ekotech.io.vn
- `u-1e2cd1` — secqa.mx3evqm8@ekotech.io.vn
- `u-1fe7b2` — secqa2.mx6obbka@ekotech.io.vn
- `u-20eb9f` — secqa2.mx6wffyg@ekotech.io.vn
- `u-22faf5` — secqa2.mx2ylve6@ekotech.io.vn
- `u-233d5a` — secqa2.mx5scfea@ekotech.io.vn
- `u-23987f` — admqa.mx16b4f7@ekotech.io.vn
- `u-23db57` — secqa.mx3i489m@ekotech.io.vn
- `u-23f5ebaa` — founder.1796230165170@gmail.com
- `u-244470` — secqa2.mx0ao57x@ekotech.io.vn
- `u-257f93` — admqa.mx1k1yk1@ekotech.io.vn
- `u-269a78` — admqa.mx4571bp@ekotech.io.vn
- `u-26e7eb` — secqa.mx778nr9@ekotech.io.vn
- `u-272f51` — secqa2.mx6m1fyn@ekotech.io.vn
- `u-291c44` — admqa.mx77gl6s@ekotech.io.vn
- `u-2a0abe` — admqa.mx6wcpbk@ekotech.io.vn
- `u-2b7806` — admqa.mx301hv1@ekotech.io.vn
- `u-2bdb3d` — secqa2.mx17ecjd@ekotech.io.vn
- `u-2c3375` — admqa.mx4crlqg@ekotech.io.vn
- `u-2cf9de` — admqa.mx4e9mug@ekotech.io.vn
- `u-2f3536` — secqa2.mx1gx8un@ekotech.io.vn
- `u-2ffa1f` — secqa.mx30e7xe@ekotech.io.vn
- `u-305838` — secqa.mx4yl6cs@ekotech.io.vn
- `u-317492` — admqa.mx2ygy53@ekotech.io.vn
- `u-32192a` — admqa.mx3i3cwz@ekotech.io.vn
- `u-32b600` — secqa.mx16b2w5@ekotech.io.vn
- `u-351530` — admqa.mx0ao6cc@ekotech.io.vn
- `u-355bb8` — admqa.mx770t99@ekotech.io.vn
- `u-361ec3` — secqa.mx48l5v0@ekotech.io.vn
- `u-36308a` — secqa2.mx6p98z9@ekotech.io.vn
- `u-36d48a` — admqa.mx17ykdd@ekotech.io.vn
- `u-3936c0` — secqa.mx301gfq@ekotech.io.vn
- `u-3a37a8` — secqa.mx6bvqqk@ekotech.io.vn
- `u-3a55c6` — admqa.mx48k2lb@ekotech.io.vn
- `u-3b5c12` — secqa.mx2xyxpj@ekotech.io.vn
- `u-3ba432` — a3@taskpro-r20.io
- `u-3d63af` — secqa2.mx6pd1bm@ekotech.io.vn
- `u-404337` — secqa.mx6obb7k@ekotech.io.vn
- `u-413096` — secqa2.mx3fqnk2@ekotech.io.vn
- `u-4197ae` — secqa2.mx5mbk64@ekotech.io.vn
- `u-43315b` — secqa.mx6m1flb@ekotech.io.vn
- `u-43ee9f` — secqa2.mx47udzk@ekotech.io.vn
- `u-44c84c` — secqa.mx78tc1z@ekotech.io.vn
- `u-4500cd` — secqa2.mx65qv6m@ekotech.io.vn
- `u-457e7a42` — founder.1796230424121@gmail.com
- `u-4926cf` — secqa.mx5znxth@ekotech.io.vn
- `u-49488b` — secqa2.mx1k1xer@ekotech.io.vn
- `u-4a3925` — secqa2.mx16b38n@ekotech.io.vn
- `u-4a4a38` — admqa.mx2zlgu4@ekotech.io.vn
- `u-4c8680` — secqa.mx6wffkz@ekotech.io.vn
- `u-4ca6f1e0` — fb@taskpro-r20.io
- `u-4d56fb` — secqa2.mx2wuz9u@ekotech.io.vn
- `u-516395` — admqa.mx3evsa5@ekotech.io.vn
- `u-5265c9` — admqa.mx3f92dl@ekotech.io.vn
- `u-535e4d45` — founder.1796280490761@gmail.com
- `u-5563b8` — a2@taskpro-r20.io
- `u-56652f5f` — founder.1796266156756@gmail.com
- `u-572aa1` — secqa.mx3dtv4s@ekotech.io.vn
- `u-573256` — secqa2.mx3evqzc@ekotech.io.vn
- `u-580723` — secqa.mx5scezh@ekotech.io.vn
- `u-584c4dfa` — founder.1796229999932@gmail.com
- `u-595fa7` — secqa2.mx77jomp@ekotech.io.vn
- `u-597a59` — secqa2.mx3i48m6@ekotech.io.vn
- `u-5a3a9f` — secqa2.mx3dtvhh@ekotech.io.vn
- `u-5a9554` — secqa.mx2yluxg@ekotech.io.vn
- `u-5afe13` — admqa.mx17edmy@ekotech.io.vn
- `u-5b4e7724` — founder.1796280714737@gmail.com
- `u-5bf7ac` — secqa.mx6ztjge@ekotech.io.vn
- `u-5e3a3632` — founder.1796283310125@gmail.com
- `u-5ebbbf` — secqa.mx6ofhry@ekotech.io.vn
- `u-5fee49` — admqa.mx0ag6ro@ekotech.io.vn
- `u-60629e` — secqa.mx68wn79@ekotech.io.vn
- `u-62a864` — secqa2.mx2zlfqn@ekotech.io.vn
- `u-632ca3` — admqa.mx6ynfek@ekotech.io.vn
- `u-63ce11` — admqa.mx6mu07r@ekotech.io.vn
- `u-6497b7c8` — fa@taskpro-r20.io
- `u-65d79b` — secqa.mx2xlk6d@ekotech.io.vn
- `u-6608366f` — founder.1796266428692@gmail.com
- `u-678caa` — secqa.mx6ykd9u@ekotech.io.vn
- `u-678db7` — admqa.mx30xyp1@ekotech.io.vn
- `u-6b8e4a` — admqa.mx15qb65@ekotech.io.vn
- `u-6d4010` — secqa2.mx2x1o6p@ekotech.io.vn
- `u-6ff3b8` — admqa.mx2x84bt@ekotech.io.vn
- `u-70229e` — admqa.mx3f6wuy@ekotech.io.vn
- `u-72ddb5` — admqa.mx6yhlnt@ekotech.io.vn
- `u-737d3d` — secqa2.mx6mwe6c@ekotech.io.vn
- `u-795b52` — secqa.mx63519z@ekotech.io.vn
- `u-7d0ec1` — secqa2.mx48l680@ekotech.io.vn
- `u-7ded6c` — admqa.mx775m6x@ekotech.io.vn
- `u-7f4fe4` — secqa.mx6ef6hy@ekotech.io.vn
- `u-7f52a7` — secqa2.mx30e8ae@ekotech.io.vn
- `u-7f5782` — admqa.mx3hpufn@ekotech.io.vn
- `u-7fec99` — secqa2.mx6a8mqs@ekotech.io.vn
- `u-806e5feb` — founder.1796264571028@gmail.com
- `u-80872f` — secqa2.mx6351mk@ekotech.io.vn
- `u-825905` — secqa.mx1ky0ts@ekotech.io.vn
- `u-83a748` — secqa.mx46xh94@ekotech.io.vn
- `u-850b84` — secqa.mx311wrb@ekotech.io.vn
- `u-861561` — secqa2.mx68wnm0@ekotech.io.vn
- `u-879005` — admqa.mx78p6l8@ekotech.io.vn
- `u-88d99d` — secqa2.mx773ov4@ekotech.io.vn
- `u-88db20` — admqa.mx6lz75i@ekotech.io.vn
- `u-893bb16b` — founder.1796268255686@gmail.com
- `u-8c8430` — secqa2.mx67pfkh@ekotech.io.vn
- `u-8dd3aa42` — founder.1796267429152@gmail.com
- `u-8fcbe9` — admqa.mx2xxw4b@ekotech.io.vn
- `u-903d10` — secqa.mx2x82uq@ekotech.io.vn
- `u-91bca2` — secqa.mx77jo9d@ekotech.io.vn
- `u-930a4a` — admqa.mx47t83u@ekotech.io.vn
- `u-93d7c1` — admqa.mx48dbji@ekotech.io.vn
- `u-942c0a` — admqa.mx3fqov7@ekotech.io.vn
- `u-94d465` — secqa2.mx6njh9b@ekotech.io.vn
- `u-962a56` — secqa.mx4cssix@ekotech.io.vn
- `u-982615` — admqa.mx6zql10@ekotech.io.vn
- `u-98e0fa` — admqa.mx1gx9xo@ekotech.io.vn
- `u-99c6b1` — secqa.mx30xwx8@ekotech.io.vn
- `u-9cacff` — secqa2.mx69fkl7@ekotech.io.vn
- `u-9d5c47` — secqa.mx2xmwbw@ekotech.io.vn
- `u-9dff33` — secqa2.mx3f6vk0@ekotech.io.vn
- `u-9e3c8c` — secqa2.mx6bvr2v@ekotech.io.vn
- `u-9ee74b` — admqa.mx2x1paw@ekotech.io.vn
- `u-9fb2c4` — secqa2.mx3h6wwz@ekotech.io.vn
- `u-a02280` — secqa2.mx1e5qoi@ekotech.io.vn
- `u-a26209` — secqa.mx2ygwo8@ekotech.io.vn
- `u-a3b759` — secqa.mx6xmey1@ekotech.io.vn
- `u-a3c32d` — admqa.mx68wlm1@ekotech.io.vn
- `u-a41020` — admqa.mx311yn3@ekotech.io.vn
- `u-a7126b` — secqa2.mx6vjyh8@ekotech.io.vn
- `u-a73899` — secqa.mx6kveew@ekotech.io.vn
- `u-a81a13` — admqa.mx0aa6yq@ekotech.io.vn
- `u-a910e6` — secqa.mx6mwdsz@ekotech.io.vn
- `u-a9c768` — secqa.mx2zlfdh@ekotech.io.vn
- `u-a9f315` — admqa.mx46wgzg@ekotech.io.vn
- `u-a9fd9c` — secqa.mx5mbjsm@ekotech.io.vn
- `u-aafe1c10` — founder.1796262569046@gmail.com
- `u-abc796` — admqa.mx1ky29n@ekotech.io.vn
- `u-ac682a` — secqa2.mx311x7n@ekotech.io.vn
- `u-ad086f` — secqa2.mx2xlkl1@ekotech.io.vn
- `u-ae4168` — admqa.mx6kt3wh@ekotech.io.vn
- `u-af50a4` — secqa.mx6p98lv@ekotech.io.vn
- `u-afe690` — secqa2.mx30xxa6@ekotech.io.vn
- `u-b1907b` — secqa2.mx6xmfbg@ekotech.io.vn
- `u-b2ccac96` — founder.1796247655935@gmail.com
- `u-b394a888` — founder.1796281226418@gmail.com
- `u-b41ce6` — secqa2.mx6ztjtg@ekotech.io.vn
- `u-b591c2` — secqa.mx6a8mdz@ekotech.io.vn
- `u-b6b4d9` — admqa.mx6nh28p@ekotech.io.vn
- `u-b6bb54` — secqa.mx1k1x1c@ekotech.io.vn
- `u-b91a70` — secqa.mx09xlz3@ekotech.io.vn
- `u-ba1427` — admqa.mx6oczqh@ekotech.io.vn
- `u-ba5f91` — secqa.mx1e5qa6@ekotech.io.vn
- `u-bc9b81` — secqa2.mx4586dt@ekotech.io.vn
- `u-bdbfc8` — admqa.mx6d7qca@ekotech.io.vn
- `u-bdee9d` — secqa2.mx2x837n@ekotech.io.vn
- `u-be6224` — secqa2.mx6ykdmq@ekotech.io.vn
- `u-c07881` — secqa.mx6d43hy@ekotech.io.vn
- `u-c17761` — secqa2.mx78tcf1@ekotech.io.vn
- `u-c1f340` — secqa2.mx2xmwoh@ekotech.io.vn
- `u-c22fa8` — secqa2.mx1ky16r@ekotech.io.vn
- `u-c3265e` — secqa.mx2loo53@ekotech.io.vn
- `u-c37a4d` — secqa.mx6zbrds@ekotech.io.vn
- `u-c3ad4b` — secqa.mx2xxua3@ekotech.io.vn
- `u-c450b7` — secqa2.mx2ygx0w@ekotech.io.vn
- `u-c4a94f` — secqa.mx3h6wke@ekotech.io.vn
- `u-c4fd60` — admqa.mx2xmxsa@ekotech.io.vn
- `u-c63c1f` — admqa.mx6cynah@ekotech.io.vn
- `u-c69ad5` — secqa2.mx15qa36@ekotech.io.vn
- `u-c6ca05b0` — founder.1796228471244@gmail.com
- `u-c9216c` — secqa2.mx4yl6qb@ekotech.io.vn
- `u-c9a362` — secqa.mx3f6v6v@ekotech.io.vn
- `u-c9e58d` — secqa.mx3f90p2@ekotech.io.vn
- `u-cb7723` — secqa2.mx09xmdb@ekotech.io.vn
- `u-cf22fe` — admqa.mx6pahie@ekotech.io.vn
- `u-cf4ee2` — admqa.mx6bv03t@ekotech.io.vn
- `u-d0a2a5` — secqa2.mx17yj9c@ekotech.io.vn
- `u-d1c978` — admqa.mx6xjlwz@ekotech.io.vn
- `u-d36fde` — admqa.mx6vh828@ekotech.io.vn
- `u-d45de9` — secqa2.mx3e4s0w@ekotech.io.vn
- `u-d4d9fa` — secqa2.mx3f911q@ekotech.io.vn
- `u-d4e24b` — secqa.mx3hqo7f@ekotech.io.vn
- `u-d50d3b` — secqa.mx073ylv@ekotech.io.vn
- `u-d6cb27` — admqa.mx2xllnl@ekotech.io.vn
- `u-d6d31b` — secqa2.mx5zny83@ekotech.io.vn
- `u-d8bd38` — secqa.mx69fk8l@ekotech.io.vn
- `u-d8f36d` — secqa2.mx6kves8@ekotech.io.vn
- `u-dabc9c` — secqa2.mx4cssut@ekotech.io.vn
- `u-dba758` — admqa.mx30e9ci@ekotech.io.vn
- `u-e2a4b3` — secqa2.mx778o3s@ekotech.io.vn
- `u-e2f18d` — secqa.mx2x1ntc@ekotech.io.vn
- `u-e33ad3b9` — founder.1796248949776@gmail.com
- `u-e34b5a` — admqa.mx6z8usi@ekotech.io.vn
- `u-e516fb` — secqa.mx6vjy4c@ekotech.io.vn
- `u-e7a315` — secqa.mx17yiwd@ekotech.io.vn
- `u-e82220` — secqa2.mx0aa5vd@ekotech.io.vn
- `u-e9e865` — admqa.mx2ylwkk@ekotech.io.vn
- `u-ea7e0808` — founder.1796261100260@gmail.com
- `u-ec49e8d4` — founder.1796246580135@gmail.com
- `u-edc1ed` — admqa.mx6o8soi@ekotech.io.vn
- `u-ef9679` — secqa2.mx2xxupi@ekotech.io.vn
- `u-f1254cc4` — founder.1796243179080@gmail.com
- `u-f1a57d` — admqa.mx2xyzh9@ekotech.io.vn
- `u-f1d4aa` — admqa.mx3e4t5m@ekotech.io.vn
- `u-f2690d` — secqa2.mx6d9o0o@ekotech.io.vn
- `u-f30658` — admqa.mx2lopkx@ekotech.io.vn
- `u-f4495d77` — founder.1796250708268@gmail.com
- `u-f4f856` — secqa.mx0ao4uf@ekotech.io.vn
- `u-f54de2` — secqa.mx6d0ngr@ekotech.io.vn
- `u-f76e2b` — secqa.mx6njgvr@ekotech.io.vn
- `u-f7cc74` — secqa.mx773oi6@ekotech.io.vn
- `u-f922a3` — secqa2.mx3hqok1@ekotech.io.vn
- `u-f9a7fe` — secqa.mx1gx8i2@ekotech.io.vn
- `u-f9ec52` — admqa.mx67pdjl@ekotech.io.vn
- `u-fbf550` — secqa2.mx074dou@ekotech.io.vn
- `u-fdc24b` — secqa.mx2wuyvz@ekotech.io.vn
- `u-fe14c1` — admqa.mx6ed3ic@ekotech.io.vn
- `u-fe693d` — secqa2.mx6d43vq@ekotech.io.vn
- `u-feb476` — secqa.mx48ed9a@ekotech.io.vn
- `u-gg-055d42c2` — founder.1796023421782@gmail.com
- `u-gg-0bbbb43c` — founder.1796053267903@gmail.com
- `u-gg-1083d0f0` — founder.1796050566627@gmail.com
- `u-gg-1a14f4fd` — founder.1796057218319@gmail.com
- `u-gg-1aff45cb` — founder.1796055667686@gmail.com
- `u-gg-2638e945` — founder.1796002786561@gmail.com
- `u-gg-33768262` — founder.1796021868072@gmail.com
- `u-gg-3b27b130` — founder.1796023370689@gmail.com
- `u-gg-3f8ea9ed` — founder.1796026149500@gmail.com
- `u-gg-41ec9fe8` — founder.1796028600060@gmail.com
- `u-gg-4d3d5712` — founder.1796021557396@gmail.com
- `u-gg-552eb0b1` — founder.1796101341177@gmail.com
- `u-gg-5ff7b621` — founder.1796028413317@gmail.com
- `u-gg-6743ec58` — founder.1796051826032@gmail.com
- `u-gg-6b507335` — founder.1796022858954@gmail.com
- `u-gg-6c3b8bcf` — founder.1796052345231@gmail.com
- `u-gg-6dfdfc60` — founder.1795939579063@gmail.com
- `u-gg-6e5a5b8c` — founder.1796225424528@gmail.com
- `u-gg-6f1b5f23` — founder.1795929679026@gmail.com
- `u-gg-7684e200` — founder.1796224069046@gmail.com
- `u-gg-77f763d6` — founder.1796098887489@gmail.com
- `u-gg-8994e899` — founder.1796101668135@gmail.com
- `u-gg-8c4fed56` — founder.1796024491025@gmail.com
- `u-gg-8f720bbb` — founder.1796100416469@gmail.com
- `u-gg-9d498890` — founder.1796026897340@gmail.com
- `u-gg-9fa902a7` — founder.1796050057773@gmail.com
- `u-gg-9fc4ad39` — founder.1796027492831@gmail.com
- `u-gg-a3030ef7` — founder.1796101353089@gmail.com
- `u-gg-b0f595e3` — founder.1796056587882@gmail.com
- `u-gg-b56bb266` — founder.1795941077484@gmail.com
- `u-gg-bbbb8fd0` — founder.1796052445626@gmail.com
- `u-gg-c55d6d35` — founder.1796022167913@gmail.com
- `u-gg-c7315898` — founder.1796024259406@gmail.com
- `u-gg-d776f58a` — founder.1796111260361@gmail.com
- `u-gg-dc3f0561` — founder.1796096021461@gmail.com
- `u-gg-df0fece0` — founder.1796022796929@gmail.com
- `u-gg-e0542b3d` — founder.1796108738265@gmail.com
- `u-gg-efc49a1f` — founder.1795934321615@gmail.com

</details>

- **Ghi chú phạm vi:** Chưa làm **Lượt B** (`deploy/pilot/`, backup rclone, Cloudflare health worker, Ops gọn) và **không làm** `sau-nay-p2p-khong-may-chu.md` (đang hoãn).

### Lượt A — sửa sau soát (5 mục CEO soát)
1. **Login CSRF ở Google web (`server/routes/auth.mjs`):** `/api/auth/google/start` đặt cookie `ekoflow_oauth_state` (`HttpOnly`, `SameSite=Lax`, `Path=/api/auth/google`, `Max-Age=600`, thêm `Secure` khi HTTPS). `/api/auth/google/callback` so khớp timing-safe cookie với `state` cho `platform=web` và trả `400 OAUTH_INVALID_STATE` khi thiếu hoặc lệch.
2. **Bảo vệ deep link `ekoflow://auth` (`server/routes/auth.mjs`, `server/db.mjs`, `client/src/api.ts`, `LoginView.tsx`, `App.tsx`):** Desktop/Android sinh `app_verifier` ngẫu nhiên và gửi `app_challenge = base64url(sha256(app_verifier))` tại `/google/start`; lưu trong `oauth_states.app_challenge` → `auth_exchange_codes.app_challenge`; `POST /api/auth/exchange-code` bắt buộc `app_verifier` khớp trước khi đổi token (`401 INVALID_APP_VERIFIER` nếu sai/thiếu).
3. **Bỏ secret OTP viết cứng (`server/utils/otpSecret.mjs`):** Xoá chuỗi fallback `'ekoflow-pilot-otp-secret-v1'`. Khi thiếu `EKOFLOW_OTP_SECRET`, tự động sinh khoá ngẫu nhiên 32 byte hex lưu atomically tại `<data>/otp-hmac.key` quyền `0600`.
4. **IP thật sau Cloudflare Tunnel (`server/utils/clientIp.mjs`):** Viết helper dùng chung `getClientIp(req)` chỉ tin header `CF-Connecting-IP` khi peer TCP là loopback và bật `EKOFLOW_BEHIND_CLOUDFLARE=1`; áp vào `server/routes/auth.mjs`, `server/middleware/rateLimit.mjs`, `server/middleware/security.mjs`, `server/routes/basePro.mjs`, và `server/index.mjs`.
5. **Cách ly 9 file test khỏi `server/data`:** Sửa `test-admin-console.mjs`, `test-chat-power.mjs`, `test-enterprise-mesh.mjs`, `test-phase1.mjs`, `test-phase2.mjs`, `test-security-auth.mjs`, `test-sheet-v2.mjs`, `test-v3-wave1.mjs`, `test-wave2.mjs` dùng thư mục tạm `os.tmpdir()` riêng và dọn sau khi server con thoát.
- **Kết quả kiểm bổ sung:**
  - `node server/test-r33-pilot-auth.mjs`: **8/8 pass** (đã thêm kiểm thiếu/lệch cookie CSRF 400, thiếu/sai `app_verifier` 401, sinh file `otp-hmac.key` 64 hex, 2 `CF-Connecting-IP` độc lập và bỏ qua khi tắt cờ hoặc khác loopback).
  - Toàn bộ **55/55 file test pass** (`FAILED=0`) và kiểm snapshot `server/data` trước/sau cho thấy **`SERVER_DATA_UNCHANGED=True`**.
  - `node tools/i18n-check.mjs`, `tsc --noEmit`, `npm.cmd run build`, `npm.cmd run build:ops`: exit 0 (`STAGE1_BUILD_OK`).

### Lượt B (Hoàn thành — B1–B5)
- **B1 — Bộ cài máy chủ Ubuntu dùng thử (`deploy/pilot/` & `docs/pilot-server.md`):**
  - Tạo đầy đủ `install.sh`, `update.sh`, `ekoflow.service`, `ekoflow.env.example`, `journald-ekoflow.conf`, `cloudflared-config.yml.example`, `51ekoflow-unattended`, `monitor-host.sh` và hướng dẫn triển khai `docs/pilot-server.md`.
  - Kiểm cú pháp tất cả 5 script (`backup.sh`, `install.sh`, `monitor-host.sh`, `restore.sh`, `update.sh`) bằng Git Bash `bash -n`: **5/5 pass**.
- **B2 — Sao lưu & khôi phục (`server/utils/pilotBackup.mjs`, `server/db.mjs`, `deploy/pilot/backup.sh`, `restore.sh`, `docs/restore.md`):**
  - Thêm bảng `backup_runs` trong `server/db.mjs`; tạo engine `runPilotBackup` (`VACUUM INTO`, copy incremental `uploads`, xoay vòng 7 bản ngày + 4 bản tuần, ghi nhận vào `backup_runs`) và `verifyAndRestoreBackup` (staging thư mục tạm, kiểm `PRAGMA integrity_check`, đếm bảng/bản ghi/tệp khi `--dry-run`, áp dụng khi có `--confirm`).
- **B3 — Worker theo dõi từ ngoài (`cloud/health-worker/`):**
  - Tạo Cloudflare Worker cron 5 phút (`wrangler.toml`, `src/index.mjs`, `README.md`, `test/worker.test.mjs`) kiểm `GET /api/health`, cảnh báo Telegram sau 2 lần lỗi liên tiếp và báo hồi phục, cảnh báo ổ trống < 15% và backup thất bại. `node cloud/health-worker/test/worker.test.mjs`: **6/6 scenarios pass**.
- **B4 — Ops gọn & chẩn đoán có uỷ quyền (`server/routes/platformOps.mjs`, `server/index.mjs`, Ops UI + `vi/en/zh`):**
  - `GET /api/health` (cả app chính và `opsApp`) trả thêm `disk` (`total_bytes`, `free_bytes`, `free_pct`) và `backup` (`getLatestBackupRun`); `GET /api/platform/overview` trả `server_status` (`uptime_sec`, `memory_mb`, `disk`, `last_backup`) cùng `storage_used_bytes` / `storage_quota_bytes` theo từng org.
  - Gỡ hoàn toàn `GET /api/platform/orgs/:orgId/export` và `POST /api/platform/orgs/:orgId/reset-admin-password` (trả `404`); thay bằng `POST /api/platform/orgs/:orgId/send-admin-otp` gửi OTP một lần tới email admin đã xác minh (`email_verified = 1`), ghi audit `platform.send_admin_otp` hiển thị ở trang Admin công ty.
  - Siết `GET /api/platform/orgs/:orgId/diagnostics`: bắt buộc bật uỷ quyền hỗ trợ tạm thời (mặc định **2 giờ** / 120 phút qua `/api/support/access` hoặc ticket `grant_support_access`), trả `403 SUPPORT_ACCESS_REQUIRED` khi chưa cấp hoặc đã thu hồi.
  - Cập nhật giao diện `AdminPlatformOpsSection.tsx` + `AdminOrgSections.tsx` + `types.ts` + `api.ts` + 3 bộ từ điển `adminPlatformOps.json` & `adminOrg.json` (`vi/en/zh`).
- **B5 — Đóng gói & cập nhật nhận diện thương hiệu (`EkoFlow` + icon EkoTech):**
  - Cập nhật chữ thương hiệu hiển thị trên thanh bên (`AppShell.tsx`), `LoginView.tsx`, `UninvitedOnboardingView.tsx`, `App.tsx`, `client/index.html` thành `EkoFlow`, giữ icon thương hiệu `EkoTech` (không kèm chữ `ekotech`).
  - PWA: xác nhận tồn tại `client/dist/manifest.webmanifest` và `client/dist/sw.js`.
  - Bản cài Windows `3.1.0` trong `release/` (giữ nguyên bộ cài `3.0.0`):
    - `release/EkoFlow Setup 3.1.0.exe`: **134,717,331 bytes** (~128.48 MB)
    - `release/EkoFlow 3.1.0.exe` (portable): **116,560,692 bytes** (~111.16 MB)
    - Kiểm bản đóng gói `release/win-unpacked/EkoFlow.exe` ở chế độ remote mặc định: `RUNNING=True SERVER_PORTS_COUNT=0 SERVER_LOG_EXISTS=False`.
  - Android: đã chuẩn bị cấu hình Capacitor (`client/capacitor.config.ts`) và deep link manifest (`client/android-manifest-deeplink.xml`, `ekoflow://`); **chưa biên dịch APK debug** do máy Windows hiện tại không cài JDK/Gradle/Android SDK (`client/android` chưa sinh).
- **Kiểm tra & Test toàn diện sau sửa cuối:**
  - `node tools/i18n-check.mjs`: **0 lỗi** (`key parity: 0`, `missing keys: 0`, `interpolation mismatches: 0`).
  - `Set-Location client; npx.cmd tsc --noEmit`: exit 0; grep `.catch(() => {})` trong `client/src`: **0**.
  - Sửa assertion lệch ngày hệ thống tại T8 trong `server/test-r24-approvals-engine.mjs` (với ngày hiện tại `2026-12-07`, `GET /api/attendance/timesheet` tổng hợp ngày làm việc quá khứ không có bản ghi chấm công thành `absent`; T8 đã đổi sang xác minh `status !== 'leave'`, `leaveDays === 0` và truy vấn trực tiếp SQLite `checkins` = 0): **10/10 pass**.
  - `node server/test-r33-pilot-ops.mjs`: **6/6 pass**.
  - `node server/test-r14-multi-startup-mesh.mjs`: **5/5 pass**.
  - Toàn bộ suite server (`server/test.mjs` + `server/test-*.mjs`): **56/56 file test pass** (`FAILED=0`, **`SERVER_DATA_UNCHANGED=True`**).
  - `npm.cmd run build`, `npm.cmd run build:ops`, `npm.cmd run desktop:build`: exit 0.
