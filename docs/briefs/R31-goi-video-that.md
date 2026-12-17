# R31 — Gọi thoại, video, họp: dùng thật được ngoài môi trường test

Vai trò: đội code. Làm theo README.md. Chuỗi giao diện mới viết bằng `t()` và thêm key đủ 3 ngôn ngữ vi/en/zh (hạ tầng i18n có từ R30A). Round chia 2 lượt A, B.

## Điều chỉnh theo R33 (ưu tiên hơn các mục bên dưới nếu mâu thuẫn)
- **Giai đoạn thử nghiệm, chi phí gần 0.** Làm sau R33 (`R33-may-chu-thu-nghiem.md`): một máy chủ trung tâm của EkoTech sau Cloudflare Tunnel.
- **Chỉ làm Lượt A.** Lượt B (SFU, khách ngoài, ghi hình, biên bản AI) **hoãn** tới khi có khách trả tiền. Giữ nguyên nội dung Lượt B trong file để làm sau.
- **TURN:**
  - Chỉ một tầng: **Cloudflare Realtime TURN** của EkoTech (miễn phí 1.000 GB/tháng).
  - Server cấp credential ngắn hạn qua API Cloudflare bằng khoá trong env (`CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`). Khoá không bao giờ xuống client.
  - Thiếu khoá thì chỉ dùng STUN, và trang chẩn đoán báo vàng.
  - **Bỏ:** TURN nhúng (node-turn), coturn cài sẵn trên VPS, hai tầng Platform/Org.
  - `deploy/coturn/` chỉ cần tài liệu tham khảo ngắn, không bắt buộc.
- **Đo mức dùng relay** (getStats → `rtc_relay_usage`) vẫn làm để Ops thấy. Quota theo gói, mặc định Free 5 GB/tháng mỗi công ty; vượt thì chỉ còn gọi thẳng, kèm thông báo.
- **Giới hạn cuộc gọi theo gói:** Free 45 phút, 1:1 và nhóm. Cảnh báo lúc còn 10 phút và 5 phút, server tự kết thúc, cho gọi lại. Mesh tối đa 5 người, người thứ 6 nhận thông báo rõ.
- **Chọn cửa sổ chia sẻ màn hình trên Electron** vẫn làm. Desktop giờ mở trang từ máy chủ, nên kiểm lại quyền media cho đúng origin đó.

## Hiện trạng (CEO đã soát)
- Gọi là mesh P2P: `client/src/hooks/useWebRtcRoom.ts`, `components/CallRoomModal.tsx`, `IncomingCallModal.tsx`; signaling `rtc:*` ở `server/ws.mjs` ~522-640.
  - Tối đa 5 người (`MAX_RTC_PEERS=5`, ws.mjs ~37).
  - SFU LiveKit chỉ là ô nhập `sfu_url`, client không dùng.
- ICE lấy từ `GET /api/rtc/config` (meetings.mjs ~969), mặc định chỉ có STUN.
  - TURN đọc theo thứ tự env `EKOFLOW_ICE_SERVERS_JSON` → admin DB → env `EKOFLOW_TURN_*`; biến env ghi đè luôn cấu hình admin mà không báo.
  - Chỉ nhận một cặp TURN tĩnh.
- Không có ICE restart khi rớt mạng; chưa có "cuộc gọi nhỡ".
- Chia sẻ màn hình dùng `getDisplayMedia({video:true, audio:false})`.
  - Electron `setDisplayMediaRequestHandler` tự lấy màn hình đầu tiên, không có hộp chọn, không có âm thanh hệ thống.
- Ghi hình chỉ ghi stream cục bộ của người bấm (useWebRtcRoom ~745-782).
- Meetings: mọi route đều `requireAuth`. Không có link cho khách, không có phòng chờ.
- `extract-actions` chỉ lưu dữ liệu client gửi lên, không có AI, không có phiên âm.

## Lượt A — Cuộc gọi chắc chắn chạy
1. **ICE/TURN cấu hình được và kiểm tra được**
   - Admin nhập nhiều ICE server (STUN/TURN/TURNS, nhiều URL).
   - Hỗ trợ TURN REST với credential tạm thời: `static-auth-secret` kiểu coturn, server tự sinh `username = <expiry>:<userId>`, `credential = HMAC-SHA1`, TTL cấu hình được.
   - Nếu env đang ghi đè thì UI admin phải hiện rõ "đang dùng cấu hình từ biến môi trường".
   - Nút **Kiểm tra kết nối** chạy ngay trên trình duyệt: tạo RTCPeerConnection, thu ICE candidate, báo có `host`/`srflx`/`relay` hay không. Không có `relay` thì cảnh báo "gọi khác mạng có thể thất bại".
   - Thêm `deploy/coturn/turnserver.conf` + service coturn trong docker-compose (cổng 3478 udp/tcp, 5349 tls), kèm hướng dẫn ngắn trong `docs/deploy-turn.md`.
   - **TURN tích hợp sẵn, không cần cài gì thêm** (CEO yêu cầu). Máy chủ công ty chạy Windows, không có Docker, nằm sau router (IP LAN 192.168.1.x).
     - Server EkoFlow tự chạy một TURN server nhúng khi admin bật "TURN tích hợp", mặc định bật.
     - Đánh giá và chọn thư viện thuần Node còn dùng được. `node-turn` 0.0.6 (MIT, cập nhật 2022) là ứng viên; thấy không ổn thì ghi lý do và chọn cách khác.
     - Shared secret tự sinh và lưu vault. `/api/rtc/config` tự cấp credential REST cho TURN nhúng.
     - Tự phát hiện IP LAN; có ô nhập IP/hostname công khai (external-ip) và dải cổng relay.
     - Cổng mặc định 3478 udp/tcp; bận cổng thì báo rõ trong trang chẩn đoán. Tạo luật Windows Firewall khi cài bản desktop/server, hoặc hướng dẫn tạo.
     - Ghi trong `docs/deploy-turn.md` cách mở cổng (port forward) trên router để nhân viên ở ngoài văn phòng gọi được.
   - **Cloudflare Realtime TURN** (tuỳ chọn cho người ở ngoài văn phòng khi không mở cổng router được).
     - Admin nhập Key ID + API token (mã hoá vault). Server gọi API Cloudflare sinh credential ngắn hạn cho từng người, gộp vào danh sách ICE.
     - Trong UI có hướng dẫn từng bước tạo key.
   - Thứ tự gộp ICE: STUN mặc định + TURN nhúng + Cloudflare (nếu có) + TURN tự nhập.
   - **EkoTech có hạ tầng TURN riêng làm mặc định cho mọi doanh nghiệp** (chủ doanh nghiệp yêu cầu).
     - TURN tầng Platform là coturn do EkoTech tự chạy trên VPS, chi phí cố định:
       - Platform Ops nhập URL `turn:`/`turns:` + `static-auth-secret`.
       - Server cấp credential REST ngắn hạn cho từng user, `username = <expiry>:<orgId>:<userId>` để truy vết theo org.
     - Mặc định bật khi đã cấu hình.
     - Có sẵn `deploy/coturn/` (turnserver.conf dùng `use-auth-secret`, `realm`, TLS 5349, dải cổng relay, `total-quota`/`user-quota`, `no-multicast-peers`, chặn IP nội bộ bằng `denied-peer-ip` để TURN không bị dùng làm cầu vào mạng LAN).
     - Có script cài trên Ubuntu VPS (`deploy/coturn/install-ubuntu.sh`) và tài liệu `docs/deploy-turn.md`.
   - **Giới hạn thời lượng cuộc gọi theo gói** (thay cho số 60 phút đang cứng).
     - Hiện `MAX_MEETING_DURATION_MINUTES = 60` (meetings.mjs ~15), cột `huddles.max_duration_minutes DEFAULT 60`, câu báo trong CallRoomModal ~154 ghi cứng "tối đa 60 phút".
     - Đổi thành cấu hình theo gói ở Platform Ops: gói miễn phí mặc định **45 phút** mỗi cuộc gọi/họp, gói trả phí đặt được (ví dụ 300 phút hoặc không giới hạn).
     - Áp cho cả gọi 1:1 lẫn họp nhóm.
     - Nhắc trước 10 phút và 5 phút, câu nhắc lấy đúng số phút của gói. Hết giờ thì server tự kết thúc phòng, client không cần làm gì.
     - Sau khi tự kết thúc có thể gọi lại ngay, phiên mới tính lại từ đầu như Zoom/Google Meet bản miễn phí. Ghi chú này phải hiện trong UI để người dùng hiểu.
     - Số người tối đa mỗi phòng cũng lấy theo gói (hiện cứng 5).
   - **Nhiều doanh nghiệp dùng chung, kiểm soát chi phí cho EkoTech**:
     - Cấu hình TURN có 2 tầng:
       - Tầng Platform (EkoTech, ở Platform Ops): TURN/Cloudflare dùng chung cho mọi org.
       - Tầng Org: admin từng doanh nghiệp tự nhập TURN hoặc key Cloudflare riêng ("tự mang key", doanh nghiệp đó tự trả phí).
     - Org có cấu hình riêng thì chỉ dùng của org đó, không dùng của Platform.
     - Đo lưu lượng relay:
       - Client đọc `getStats()` khi kết thúc cuộc gọi, lấy số byte gửi/nhận qua candidate-pair loại `relay`, gửi lên server.
       - Server cộng dồn theo org/tháng (bảng `rtc_relay_usage`).
       - Platform Ops xem được bảng lưu lượng theo org.
     - Hạn mức relay theo org/tháng cho TURN Platform:
       - Mặc định gói miễn phí 20 GB/tháng; Platform Ops đặt được theo gói.
       - Vượt hạn mức thì `/api/rtc/config` ngừng cấp credential TURN Platform cho org đó (vẫn còn STUN + TURN nhúng/riêng của org).
       - Báo admin org "Đã dùng hết lưu lượng gọi qua máy chủ trung gian tháng này", kèm gợi ý nâng gói hoặc tự nhập key.
     - Ở Platform Ops, cấu hình Cloudflare chung mặc định **tắt**. Bật lên phải xác nhận, vì phí tính vào tài khoản EkoTech.
2. **Tự kết nối lại**
   - `iceconnectionstatechange` → `disconnected` quá 3 giây thì ICE restart (`restartIce()` + renegotiate qua signaling). `failed` thì tạo lại peer.
   - WebSocket rớt rồi nối lại thì tự vào lại phòng.
   - UI hiện "Đang kết nối lại…" trên ô của người đó; quá 30 giây không được thì báo và cho bấm thử lại.
3. **Cuộc gọi nhỡ và lịch sử**
   - Không ai bắt máy sau 45 giây, hoặc người gọi huỷ trước khi có người nghe: ghi `call_logs` (người gọi, người nhận, kiểu thoại/video, thời lượng, trạng thái answered/missed/declined/cancelled).
   - Gửi thông báo "Cuộc gọi nhỡ" và tin hệ thống trong kênh/DM có nút **Gọi lại**.
   - Tab lịch sử cuộc gọi.
   - Đang có cuộc gọi khác thì người gọi tới nhận trạng thái "máy bận".
4. **Thiết bị**
   - Màn kiểm tra trước khi vào: xem trước camera, thanh mức âm mic, nút phát thử loa.
   - Chọn mic/cam/loa; đổi được giữa cuộc gọi bằng `replaceTrack`, không phải thoát ra.
   - Cắm hoặc rút thiết bị (`devicechange`) thì cập nhật danh sách và tự chuyển về thiết bị mặc định.
   - Từ chối quyền mic/cam thì hiện hướng dẫn mở quyền đúng theo trình duyệt hoặc Windows. Không chạy trên HTTPS và không phải localhost thì báo rõ "Cần HTTPS để dùng mic/camera".
5. **Chia sẻ màn hình trong Electron**
   - Hộp chọn nguồn (từng màn hình, từng cửa sổ, có ảnh thu nhỏ) qua `desktopCapturer.getSources` + IPC, không tự lấy màn hình đầu tiên.
   - Có tuỳ chọn "Chia sẻ âm thanh máy tính" (Windows: `audio: 'loopback'`).
   - Trên web thì bật `audio: true` khi trình duyệt hỗ trợ.
   - Người xem có nút phóng to toàn màn hình.
6. **Quyền media Electron**
   - `setPermissionRequestHandler` chỉ cho phép `media`, `display-capture` và `notifications` với origin của app; origin khác thì từ chối.
   - Kiểm tra quyền micro/camera của Windows và hướng dẫn khi bị tắt.

## Lượt B — Họp nhiều người, khách ngoài, ghi và biên bản
1. **SFU LiveKit khi cần hơn 5 người**
   - Admin nhập `livekit_url`, `api_key`, `api_secret` (mã hoá).
   - Server cấp token bằng `livekit-server-sdk`; client dùng `livekit-client`.
   - Phòng có trên 4 người, hoặc admin bật "luôn dùng SFU", thì chuyển sang LiveKit; không cấu hình thì giữ mesh và chặn người thứ 6 kèm thông báo rõ ràng.
   - Lưới video phân trang, ưu tiên người đang nói (active speaker).
2. **Link họp cho khách và phòng chờ**
   - Tạo link mời có hạn dùng. Khách nhập tên, vào phòng chờ; chủ phòng duyệt hoặc từ chối, hoặc khoá phòng.
   - Khách chỉ vào được đúng phòng đó, không thấy dữ liệu khác của tổ chức.
   - Rate limit khi tạo yêu cầu vào phòng.
3. **Ghi hình cả cuộc họp**
   - Ghi bản trộn: âm thanh mọi người trộn bằng AudioContext, video ghép lưới bằng canvas `captureStream`; khi đang chia sẻ màn hình thì ưu tiên màn hình.
   - Bắt đầu ghi thì mọi người thấy biểu tượng và thông báo "Cuộc họp đang được ghi".
   - File lưu vào Drive của người tổ chức, chia sẻ cho người tham dự.
   - Dùng LiveKit thì ưu tiên Egress nếu có cấu hình.
4. **Biên bản họp bằng AI (thật, không giả)**
   - Có khóa Gemini (đã có ở bot_settings): gửi file ghi âm/ghi hình để lấy bản phiên âm, tóm tắt, quyết định và việc cần làm. Việc cần làm tạo được thành task có người phụ trách.
   - Không có khóa: nút bị tắt kèm hướng dẫn "Admin cần nhập khóa AI". Không trả kết quả giả.
   - `extract-actions` cũ giữ làm đường nhập tay.

## Nghiệm thu
- `server/test-r31-calls.mjs` phải kiểm:
  - `/api/rtc/config` trả TURN REST credential đúng định dạng, hết hạn đúng TTL; env ghi đè được báo lại cho admin;
  - signaling restart ICE;
  - call log missed/declined/cancelled/answered + thông báo cuộc gọi nhỡ;
  - "máy bận";
  - credential TURN Platform có `orgId` trong username, TURN riêng của org được ưu tiên hơn TURN Platform;
  - vượt hạn mức relay thì không cấp TURN Platform nữa;
  - giới hạn thời lượng theo gói (gói miễn phí 45 phút: server tự kết thúc phòng đúng giờ, gói trả phí theo cấu hình);
  - số người tối đa theo gói;
  - chặn người thứ 6 khi không có SFU;
  - token LiveKit đúng quyền phòng (lượt B);
  - link khách hết hạn bị từ chối, khách chờ duyệt, khách không truy cập được API khác (lượt B);
  - biên bản AI khi không có khóa trả lỗi rõ ràng, không trả dữ liệu giả (lượt B).
- Client: không có `catch` nuốt lỗi; mọi trạng thái loading/lỗi/thành công có thông báo.
- Chạy toàn bộ test + `npm run build` + `build:ops`. Ghi "Kết quả" theo lượt.
- Ghi rõ những gì cần hạ tầng thật mới thử hết được (TURN công khai, LiveKit server), kèm cách CEO tự thử.

## Kết quả
### Lượt A (Hoàn thành — chỉnh theo R33 & nhánh `feat/r31-calls-relay-mesh-electron`)
- **Cloudflare TURN, tự kết nối lại & đổi thiết bị (đã gộp vào `main` trước đó):**
  - `server/routes/meetings.mjs` cấp credential Cloudflare Realtime TURN ngắn hạn (`CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`), fallback về STUN khi thiếu khoá.
  - `client/src/hooks/useWebRtcRoom.ts` tự động `restartIce()` sau 3 giây `disconnected`, tự chuyển mic/cam khác khi bị rút thiết bị (`devicechange`).
  - `server/utils/callInvites.mjs` + `client/src/components/CallHistoryPanel.tsx`: cuộc gọi nhỡ (chuông quá 45s), lịch sử cuộc gọi và nút Gọi lại.
- **Đo lưu lượng TURN relay & hạn mức Free 5 GB/tháng:**
  - `server/utils/planConfig.mjs` (`CALL_PLAN_LIMITS.relayQuotaBytes`: Free 5 GB, Standard 20 GB, Pro 100 GB, Enterprise không giới hạn; `vnMonthKey()`).
  - `server/db.mjs`: thêm bảng `rtc_relay_usage` + chỉ mục `idx_rtc_relay_usage_org_month`.
  - `server/routes/meetings.mjs`: thêm `POST /api/rtc/relay-usage`, kiểm quota trong `GET /api/rtc/config` (vượt 5 GB và không có TURN riêng thì chỉ trả STUN + `relay_quota_exceeded: true` + `relay_notice`), trả thêm `relay_used_bytes`/`relay_quota_bytes`/`relay_exceeded` trong `GET /api/calls/usage`.
  - `server/routes/platformOps.mjs`: bổ sung `rtc_relay_bytes` & `rtc_relay_quota_bytes` theo org trong `GET /api/platform/overview`.
  - `client/src/hooks/useWebRtcRoom.ts` + `client/src/api.ts`: đọc `pc.getStats()` định kỳ (60s) và khi đóng peer/phòng, gửi delta byte candidate `relay` lên `/api/rtc/relay-usage` và hiện thông báo khi vượt quota.
- **Giới hạn 45 phút gói Free & i18n phòng họp:**
  - Cảnh báo đủ 2 mốc **10 phút** và **5 phút** trước khi server tự đóng phòng; khi nhận `huddle:expired`, `App.tsx` thông báo rõ và nhắc người dùng có thể bấm **Gọi lại** ngay.
  - Đưa chuỗi cảnh báo/đếm giờ và hộp chọn màn hình Electron trong `client/src/components/CallRoomModal.tsx` vào `t()` với đủ 3 ngôn ngữ `vi/en/zh` trong `client/src/locales/{vi,en,zh}/calls.json`.
- **Chặn người thứ 6 ở chế độ mesh (tối đa 5):**
  - `POST /api/huddles/:id/join` và `/api/huddles/join-code` trả `403 CALL_ROOM_FULL` kèm câu báo rõ số tối đa; WebSocket `rtc:join` (`server/ws.mjs`) trả `rtc:room-full` với `code: 'CALL_ROOM_FULL'`; `App.tsx` bắt lỗi ở tất cả nút Tham gia để hiện toast rõ ràng.
- **Electron chia sẻ màn hình & quyền media theo origin:**
  - `desktop/desktopHelpers.cjs`: thêm `isMediaPermissionAllowed` và `isDisplayCaptureAllowed` kiểm tra chặt `activeAllowedOrigin`.
  - `desktop/main.cjs` + `desktop/preload.cjs`: áp dụng vào `setPermissionCheckHandler`, `setPermissionRequestHandler` và `setDisplayMediaRequestHandler` (hỗ trợ chọn màn hình/cửa sổ cụ thể và tuỳ chọn `audio: 'loopback'` chia sẻ âm thanh máy tính trên Windows).
- **Kiểm thử & Build:**
  - `node server/test-r31-calls.mjs`: pass; kèm chạy lại toàn bộ suite server + `i18n-check` + `tsc --noEmit` + `npm run build` + `build:ops`.
  - *(Ghi chú: Lượt B — SFU LiveKit, khách ngoài, ghi hình trộn và biên bản AI — được hoãn theo R33.)*
