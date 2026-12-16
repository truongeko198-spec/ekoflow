# (HOÃN — làm khi đã có khách trả tiền) EkoFlow không máy chủ: các máy đang hoạt động cùng giữ dữ liệu, Cloudflare chỉ trung chuyển

Vai trò: đội code. Làm theo README.md. Chuỗi giao diện mới viết bằng `t()` và có đủ key vi/en/zh (R30). Đây là chương trình nhiều round; CEO giao từng lượt, làm đúng thứ tự.

## Định hướng của chủ sản phẩm (bắt buộc)
- **Không có máy chủ.** Không VPS, không "máy chủ công ty", không có máy nào bắt buộc phải bật.
  - Mọi thiết bị đang mở EkoFlow của một công ty là một **nút ngang hàng**.
  - Các nút cùng giữ dữ liệu: dữ liệu được mã hoá, **băm nhỏ thành mảnh** (Reed-Solomon) và rải lên bộ nhớ các máy đang hoạt động.
- **Cloudflare của EkoTech chỉ làm trung chuyển:**
  - tín hiệu cho các máy tìm và nối với nhau;
  - TURN/SFU khi không nối thẳng được;
  - hộp đệm tạm cho mảnh đã mã hoá khi chưa đủ máy nhận, xoá khi đã rải xong;
  - môi giới đăng nhập Google, gửi mail OTP, nhận heartbeat cho Ops.
  - Cloudflare không giữ khoá giải mã và không đọc được nội dung.
- **EkoFlow Ops chỉ để theo dõi và hỗ trợ.** Không đọc được dữ liệu khách.
- **Chạy trên mọi nền tảng:** desktop Windows/macOS/Linux, trình duyệt/PWA trên điện thoại, app Android/iOS (Capacitor).
- **Tài khoản:** email nhận OTP hoặc đăng nhập Google. Dùng được ngay sau khi cài, doanh nghiệp không phải tạo gì.

## Hiện trạng (CEO đã soát)
- **`server/meshStorage.mjs` đã có phần lõi dùng lại được:**
  - mã Reed-Solomon trên GF(256) (`encodeCiphertextToShards` / `decodeCiphertextFromShards`, mặc định k=2, m=2);
  - mã hoá phong bì DEK/KEK;
  - chọn nút đặt mảnh (`selectPlacementNodes`), heal, proof-of-storage;
  - hộp đệm R2 và xoá khi đã đồng bộ (`evictSyncedR2Buffers`).
  - Nhưng **các "nút" chỉ là thư mục** `cloud-store/mesh-nodes` trên cùng một máy. Chưa có truyền mảnh giữa các máy thật.
- **Kiến trúc hiện tại là một server tập trung:**
  - mỗi desktop spawn `server/index.mjs` với SQLite riêng (`desktop/main.cjs` ~186);
  - client nối tới server bằng REST + WebSocket.
  - Hai desktop không đồng bộ gì với nhau. Nhân viên chỉ dùng chung được khi cùng trỏ vào một máy (`?server=`), tức là vẫn có máy chủ.
- **Chưa có `RTCDataChannel`** ở đâu trong client. WebRTC hiện chỉ dùng cho cuộc gọi, tín hiệu đi qua WS của server.
- **Yjs đã dùng cho Docs/Sheets** (R27), nhưng đồng bộ qua server.
- **Lỗ đăng nhập:**
  - `POST /api/auth/google` (`routes/auth.mjs` ~270) và `/register` khi không có công ty đều **tự cho người lạ vào `org-ekotech`**.
  - Đăng nhập Google cần `GOOGLE_CLIENT_ID` trong env từng máy.
  - Chưa có đăng ký bằng email OTP; "OTP" hiện có chỉ là TOTP 2FA.
- **Ops** (`desktop/ops-main.cjs`, `routes/platformOps.mjs`) chạy như superadmin trên DB, xuất được toàn bộ dữ liệu org (~619) và reset mật khẩu admin (~510).
- **Build chỉ có `--win`.** `desktop-tauri/` là hướng cũ, không dùng.

## Kiến trúc (bắt buộc theo)

### K1. Nút và vai trò thiết bị
- **Nút đầy đủ:** desktop Windows/macOS/Linux, và app Android/iOS khi cắm sạc + Wi-Fi.
  - Giữ bản sao dữ liệu có cấu trúc của các phạm vi mình được phép.
  - Nhận giữ mảnh file theo hạn mức bộ nhớ người dùng cho phép (mặc định 10% ổ trống, tối đa 50 GB; chỉnh được).
  - Tham gia heal.
- **Nút nhẹ:** trình duyệt/PWA, điện thoại khi dùng pin hoặc 4G.
  - Giữ dữ liệu gần đây của mình trong IndexedDB/OPFS.
  - Không nhận giữ mảnh của người khác.
  - Đọc phần còn thiếu từ nút đang online.
- **Mọi nút có cùng giao thức, không nút nào đặc biệt.**
  - Server Node hiện có ở mỗi desktop vẫn giữ: nó thành "nút cục bộ", và REST/WS chỉ phục vụ UI trên chính máy đó.
  - Desktop vai nhân viên **không còn trỏ sang máy khác** nữa; dữ liệu đến bằng đồng bộ P2P.

### K2. Danh tính và khoá (thay cho phiên đăng nhập do server cấp)
- **Mỗi thiết bị** có cặp khoá Ed25519 (ký) + X25519 (mã hoá), lưu trong kho an toàn của hệ điều hành:
  - Electron `safeStorage`;
  - Keychain/Keystore trên mobile;
  - WebCrypto non-extractable trên web.
- **Mỗi công ty** có khoá gốc tổ chức do người lập công ty tạo khi lập.
  - Khoá gốc được bọc bằng mật khẩu khôi phục.
  - Cho tải "khóa khôi phục" một lần.
- **Thành viên được chứng nhận bằng chứng chỉ có chữ ký:**
  - admin ký `membership(user, role, từ lúc, tới lúc)`;
  - người dùng ký `device(user, devicePubKey)`.
  - Mọi nút kiểm chuỗi chữ ký này trước khi chấp nhận dữ liệu hoặc kết nối từ nút khác.
- **Thu hồi thiết bị/thành viên:**
  - Bản ghi thu hồi có chữ ký lan qua mạng.
  - Các phạm vi liên quan đổi khoá (key rotation).
  - Thiết bị bị thu hồi nhận lệnh tự xoá dữ liệu khi kết nối lại (best effort).
  - Ghi rõ trong tài liệu: dữ liệu cũ thiết bị đó đã giải mã thì không thu hồi được.

### K3. Đăng nhập email OTP và Google, không có máy chủ
- Worker xác minh email, rồi ký **attestation** Ed25519 `{email, email_verified, provider, devicePubKey, nonce, exp 120 giây}`. Khoá công khai của EkoTech được nhúng trong app.
- **OTP:** 6 số, hết hạn 10 phút, lưu dạng hash ở Durable Object, sai 5 lần thì khoá, rate limit theo IP và email, gửi lại sau 60 giây. Luôn trả cùng một thông báo, không lộ email có tồn tại hay không.
- **Google:**
  - Một OAuth Client "Web application" của EkoTech. Redirect URI duy nhất là `https://<EDGE_DOMAIN>/v1/auth/google/callback`.
  - Desktop mở trình duyệt hệ thống, rồi quay về app bằng deep link `ekoflow://auth`. Web dùng redirect. Capacitor dùng deep link.
  - `return` chỉ nhận `ekoflow://` hoặc origin web chính thức của app.
- **Ràng buộc với công ty** (bỏ hết chỗ gán mặc định `org-ekotech`). Có attestation rồi, thiết bị chỉ vào được công ty khi:
  - (a) admin đã thêm email, tức đã có membership ký sẵn;
  - (b) có link mời ký bởi admin, còn hạn;
  - (c) email thuộc domain được tự vào, hoặc vào trạng thái chờ duyệt.
  - Không thoả điều kiện nào thì báo "Bạn chưa được mời", kèm nút "Gửi yêu cầu tham gia".
- **Thêm thiết bị mới cho cùng người dùng:** đăng nhập OTP/Google, rồi một thiết bị khác của người đó hoặc admin đang online ký `device(...)` và chuyển khoá phạm vi (bọc X25519).
  - Không có máy nào online thì thiết bị mới chờ, có thông báo rõ.
  - Hoặc người dùng nhập mật khẩu khôi phục cá nhân để mở bản sao khoá đã bọc. Bản sao này lưu trong hộp đệm R2: mã hoá rồi, Worker không đọc được.
- **Mật khẩu ngoại tuyến** là tuỳ chọn, để mở app khi mất mạng; chỉ mở khoá cục bộ.

### K4. Tín hiệu và kết nối giữa các máy
- **Edge Worker** đặt ở `cloud/edge-worker/` (Wrangler + TypeScript).
  - Mỗi công ty có một Durable Object `OrgRoom`, đóng vai:
    - danh sách nút online (presence);
    - chuyển tín hiệu WebRTC (offer/answer/ICE);
    - lease bầu nút trưởng (K7).
  - Kết nối tới `OrgRoom` phải có chữ ký thiết bị + chứng chỉ thành viên. Worker chỉ kiểm chữ ký, không đọc nội dung.
- **Giữa các nút: WebRTC DataChannel.**
  - Thư viện: `node-datachannel` cho Node/Electron (tra phiên bản stable mới nhất); trình duyệt và Capacitor dùng API WebRTC sẵn có.
  - Thứ tự đường nối: thẳng (STUN) → TURN của Cloudflare. Credential TURN ngắn hạn do Worker cấp.
- **Trong LAN:** desktop tìm nhau bằng mDNS/UDP broadcast và nối thẳng, không cần internet.
  - Mất internet thì cả văn phòng vẫn đồng bộ được qua LAN.
- **Giao thức nút ↔ nút** (`server/p2p/protocol.mjs`):
  - khung tin có phiên bản;
  - bắt tay kiểm chứng chỉ;
  - các kênh `sync`, `shard`, `rpc`, `presence`;
  - giới hạn băng thông;
  - chống phát lại (replay).

### K5. Đồng bộ dữ liệu có cấu trúc (thay vai trò DB trung tâm)
- **Mỗi thay đổi là một "op":**
  - các trường: `{id, org, scope, type, payload, user, device, hlc, sig}`;
  - ký bởi thiết bị;
  - sắp thứ tự bằng **Hybrid Logical Clock**.
- **Mỗi nút áp op vào SQLite cục bộ bằng reducer xác định.** Cùng tập op thì mọi nút ra cùng trạng thái.
  - Quy tắc gộp: LWW theo từng trường, tập add-wins, bộ đếm dạng CRDT.
  - Docs/Sheets giữ Yjs: cập nhật Yjs gói vào op của scope tài liệu.
- **Kiểm quyền ở mọi nút:** op chỉ được áp khi người ký có quyền tại thời điểm `hlc`, theo chuỗi membership/ACL có chữ ký. Op sai quyền bị bỏ, và mọi nút bỏ giống nhau.
- **Phạm vi và mã hoá:**
  - Mỗi scope có khoá riêng. Scope là: toàn công ty, từng nhóm chat/DM, từng tài liệu/bảng, nhân sự-lương, chấm công cá nhân, hộp mail cá nhân...
  - Op được mã hoá bằng khoá scope.
  - Bản mã có thể nằm ở nhiều nút để luôn có sẵn, nhưng chỉ ai có khoá mới đọc được.
- **Đồng bộ:**
  - trao đổi vector HLC theo scope → gửi op còn thiếu;
  - nén thành snapshot định kỳ, có chữ ký;
  - op cũ hơn snapshot thì dọn.
- **Đánh giá và chọn công cụ** trước khi viết: tự viết op-log, `cr-sqlite`, Automerge.
  - Ghi lý do vào `docs/p2p-architecture.md`.
  - Ưu tiên giữ nguyên route REST hiện có: route đổi từ "ghi SQLite" sang "phát op", và đọc vẫn từ SQLite cục bộ.
- **Chuyển từng module sang op**, theo thứ tự ở mục Lộ trình.

### K6. Kho file băm mảnh trên các máy (biến mesh giả lập thành thật)
- File được mã hoá (DEK riêng, bọc bằng khoá scope), rồi Reed-Solomon chia **k mảnh dữ liệu + m mảnh dự phòng**, sau đó đặt lên các nút đầy đủ khác nhau.
  - Ưu tiên khác người dùng, khác máy, đang online nhiều.
  - Cấu hình mặc định theo số nút đầy đủ của công ty:
    - 3–4 nút: k=2, m=2;
    - 5–9 nút: k=3, m=3;
    - từ 10 nút: k=4, m=4.
    - Mỗi mảnh nằm trên ít nhất 1 nút khác nhau. Dữ liệu nhỏ dưới 256 KB thì nhân bản nguyên khối, ít nhất 3 bản.
- **Hộp đệm trung chuyển R2:**
  - Mảnh chưa đặt đủ thì tạm nằm ở R2 dưới dạng bản mã, có TTL.
  - Đặt đủ và đã kiểm thì xoá. Dùng lại `evictSyncedR2Buffers`.
  - Công ty dưới 3 nút đầy đủ: cảnh báo đỏ ở trang quản trị ("dữ liệu chưa đủ dự phòng"). Admin có thể bật "giữ bản sao mã hoá trên R2" làm lưới an toàn.
- **Heal:**
  - Nút trưởng định kỳ (mặc định mỗi 15 phút, đọc từ cấu hình) kiểm sức khỏe manifest.
  - Mảnh nằm trên nút offline quá 72 giờ (cấu hình được) thì tái tạo và đặt sang nút khác.
  - Proof-of-storage ngẫu nhiên.
- **Truyền file kiểu bầy đàn (swarm):**
  - Tải song song k mảnh từ nhiều nút qua DataChannel, mỗi mảnh chia khối 64 KB, có checksum.
  - Tải tiếp khi rớt mạng. Ưu tiên nút cùng LAN.
  - Gửi file trong chat: người gửi phát manifest ngay; người nhận kéo mảnh. Người gửi tắt máy rồi thì mảnh vẫn ở R2 hoặc các nút khác.
- **Hộp thư chờ:** op và mảnh gửi cho người đang offline được đệm mã hoá ở R2/Durable Object, có TTL (mặc định 30 ngày), tới khi có nút nhận.

### K7. Việc chạy định kỳ khi không có máy chủ
- Nhắc việc, SLA phê duyệt, quy tắc chấm công, nhắc OKR, heal, backup... do **nút trưởng** chạy.
  - Nút trưởng giữ lease ở `OrgRoom`, gia hạn mỗi 30 giây.
  - Mất lease thì nút khác lên thay.
- Mọi job **idempotent**: id op được sinh xác định từ khoá job + kỳ chạy, để hai nút chạy trùng không tạo bản ghi đôi.
- **Mất internet:** nút trưởng bầu trong LAN theo thứ tự id thiết bị nhỏ nhất đang online. Op trùng được gộp nhờ id xác định.

### K8. Endpoint công khai không có máy chủ
- Form công khai của Base, link khách vào họp, file chia sẻ ra ngoài: người ngoài vào URL của Worker.
  - Worker chuyển yêu cầu tới một nút online của công ty qua `OrgRoom`.
  - Không có nút nào online thì đệm bản mã (form), hoặc báo "tạm không khả dụng" (file, họp).
- Mail IMAP/SMTP: chính thiết bị của chủ hộp thư kéo và gửi. Thiếu thiết bị online thì mail chờ tới lúc có.

### K9. Ops, giấy phép, gói
- **Ops** gọi API Ops của Worker, dữ liệu ở D1:
  - bản cài, phiên bản, số nút online, mức dự phòng dữ liệu (số manifest dưới ngưỡng);
  - mức dùng TURN/R2;
  - ticket, giấy phép.
  - Heartbeat chỉ gửi số liệu, không gửi nội dung, tên người hay tên file.
  - Nhân viên EkoTech đăng nhập Google (danh sách cho phép) + TOTP. Mọi thao tác có audit.
- **Hỗ trợ từ xa:**
  - Chỉ chạy khi admin doanh nghiệp bấm "Cho EkoTech hỗ trợ" (có thời hạn, mặc định 2 giờ).
  - Ops chỉ gửi được các lệnh chẩn đoán định sẵn: chẩn đoán, heal, rebuild FTS, gửi log đã lọc secret.
  - **Gỡ** route xuất dữ liệu org và reset mật khẩu admin.
- **Giấy phép** là JSON ký Ed25519: `org_id`, `plan`, `max_users`, `call_max_minutes` (Free = 45), `max_call_participants`, `turn_quota_gb`, `r2_buffer_quota_gb`, `expires_at`.
  - Các nút kiểm offline; gia hạn mềm 14 ngày.
  - Worker từ chối cấp TURN/R2 vượt quota.

### K10. Đa nền tảng
- **electron-builder:**
  - Windows: nsis + portable;
  - macOS: dmg x64 + arm64;
  - Linux: AppImage + deb.
  - CI `.github/workflows/desktop.yml` build cả 3. Chưa có chứng chỉ ký thì để trống và ghi rõ.
- **PWA:** nút nhẹ đầy đủ chức năng (chat, việc, lịch, duyệt, chấm công, gọi), có push.
- **Capacitor:**
  - Android: APK debug, deep link, quyền camera/micro/thông báo, chế độ nút đầy đủ khi cắm sạc + Wi-Fi.
  - iOS: cấu hình sẵn, kèm bước build trên Mac.
- **`docs/platform-matrix.md`:** bảng tính năng × nền tảng. Ô nào không làm được thì ghi lý do.

## Lộ trình (mỗi dòng là một lượt, CEO giao lần lượt)
| Lượt | Nội dung | Nghiệm thu chính |
|---|---|---|
| **R33A** | K2 + K3 + bộ khung Edge Worker (OTP, môi giới Google, mail, cấp TURN, `OrgRoom` presence) + sửa lỗ `org-ekotech` | `server/test-r33-identity.mjs`: OTP (hết hạn, sai 5 lần, rate limit, không lộ email), attestation (sai chữ ký / nonce dùng lại / hết hạn → từ chối), người lạ không vào được org, mời/domain vào đúng org, thu hồi thiết bị. Worker có test riêng chạy bằng `wrangler dev`/Miniflare. |
| **R33B** | K4: DataChannel giữa các nút, tín hiệu qua `OrgRoom`, LAN mDNS, TURN dự phòng, giao thức nút ↔ nút | `server/test-r33-p2p.mjs`: bật **3 nút thật** (3 process, 3 thư mục dữ liệu) trên một máy; bắt tay chứng chỉ; nút không có chứng chỉ bị từ chối; nối lại khi một nút tắt/bật; chạy được khi tắt Worker (LAN). |
| **R34A** | K5 lõi: op-log, HLC, reducer, kiểm quyền, khoá scope, snapshot + module Danh bạ/Tổ chức/Chat | 3 nút gửi tin đồng thời, tắt một nút rồi bật lại thì hội tụ cùng trạng thái; op sai quyền bị bỏ ở cả 3 nút; người ngoài scope không giải mã được. |
| **R34B** | Chuyển Tasks, OKR, Lịch, Phê duyệt, Chấm công sang op + K7 nút trưởng | Job định kỳ không chạy trùng khi 2 nút tranh lease; phê duyệt nhiều bước đúng thứ tự khi duyệt trên các máy khác nhau. |
| **R34C** | Chuyển Docs/Sheets (Yjs qua P2P), Base, Drive metadata, Thông báo, Mail (K8) | Sửa tài liệu đồng thời trên 3 nút không mất chữ; form công khai đi qua Worker tới nút online. |
| **R35** | K6: mảnh thật trên các nút, hộp đệm R2, heal, proof-of-storage, swarm, hộp thư chờ | Tải file 200 MB, tắt bớt nút mà vẫn còn ≥ k mảnh thì vẫn mở được; mảnh trên nút "chết" được heal sang nút khác; R2 rỗng sau khi đặt đủ; tải tiếp sau khi rớt mạng. |
| **R36** | K9 + K10: Ops tách hẳn, giấy phép, hỗ trợ có kiểm soát, build 3 hệ điều hành + PWA + Android | `server/test-r33-ops.mjs`: giấy phép, lệnh hỗ trợ chỉ chạy khi được cấp quyền, route export/reset trả 404, heartbeat không có nội dung; CI hợp lệ. |

Mọi lượt đều phải:
- chạy toàn bộ test cũ, `npm run build`, `build:ops`;
- ghi "Kết quả" theo lượt;
- nếu đã đổi kiến trúc mà test cũ theo mô hình server tập trung không còn đúng, viết lại test cho đúng mô hình mới và liệt kê trong "Kết quả". Không xoá test cho qua.

## Kết quả
(đội code điền)
