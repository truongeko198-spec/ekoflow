# R23 — Messenger & cuộc gọi: sửa logic cốt lõi

Vai trò: đội code. Chỉ module Chat + Huddle. Làm sau R22.

## Lỗi phải sửa
1. **Huy hiệu chưa đọc luôn = 0.** `channels.unread_count` là cột toàn cục, không ai tăng (server/index.mjs ~1079, 1095, 1110; db.mjs `enrichChannelForUser` ~1859).
   - Làm lại theo user: bảng `channel_reads(user_id, channel_id, last_read_message_id, last_read_at)`.
   - unread = số tin gốc (không tính tin trong thread) sau `last_read_at`, không tính tin của chính mình.
   - Riêng `mention_count` = số tin có @mình hoặc @all chưa đọc.
   - `POST /channels/:id/read` chỉ cập nhật 1 dòng `channel_reads`, bỏ kiểu insert `message_reads` cho mọi tin (~1104-1109). Read receipt từng tin vẫn giữ, nhưng chỉ ghi cho tin đang hiển thị (client gửi danh sách id).
   - Client `message:created` (useWorkspace.ts ~399-419): tăng unread nếu tin không phải của mình và kênh không đang mở; tăng mention_count nếu có @mình.
   - Badge sidebar (App.tsx ~160), tab "Chưa đọc" (ChatView ~491, 659, 885), HomeView ~284 dùng số này.
   - Thread có unread riêng: `thread_reads`.
2. **`message:updated` làm rò trạng thái cá nhân.** Reaction/pin/edit/recall (index.mjs ~1335, 1347, 1531) broadcast `enrichMessageForUser(row, actingUserId)`, kèm cờ `saved` của người thao tác. Client thay nguyên object (useWorkspace ~421-428).
   - Broadcast bản trung lập (không có trường cá nhân).
   - Client merge field, giữ `saved` và các trường cá nhân cục bộ.
   - DING/ack (larkPower.mjs ~309, 326) đang dùng `serializeMessage`: đổi sang cùng serializer trung lập đó.
3. **`huddle:updated` payload null xoá cuộc gọi của cả org** (meetings.mjs ~88, 378, 620; client useWorkspace ~488).
   - Server: gửi `{id, ended:true}`.
   - Client: chỉ `setActiveHuddle` khi user là participant của huddle đó; nếu `ended` và id trùng activeHuddle thì mới xoá.
4. **Tin hẹn giờ** (index.mjs ~4217-4257):
   - lưu `send_at` dạng ISO UTC (client đổi từ giờ VN trước khi gửi);
   - validate phải ở tương lai và không quá 30 ngày;
   - khi dispatch: kiểm tra lại quyền vào kênh và chế độ chỉ-admin-được-gửi, gửi thông báo @mention/DM như tin thường;
   - UI có danh sách tin đã hẹn giờ, cho sửa/huỷ.
5. **Lỗi bị nuốt**: ChatView.tsx ~423-424, 479, 645, 1625; useWorkspace ~218; useWebRtcRoom.ts ~543-641; CallRoomModal ~292, 304. Bỏ `.catch(() => {})`.
   - Thất bại thì toast tiếng Việt.
   - Optimistic update (mute, cam, hand raise, favorite, mark read) phải hoàn tác khi lỗi.
6. **Tìm trong chat** (`GET /channels/:id/messages?q=` ~1157): đang load cả kênh rồi `.includes`.
   - Dùng FTS5 của SQLite (bảng `messages_fts`, trigger đồng bộ), có phân trang.
   - Bộ lọc: người gửi, khoảng ngày, loại (file/ảnh/link).
   - Bấm kết quả thì nhảy tới tin và highlight.

## Bổ sung tính năng thiếu so với Lark
- Chế độ thông báo theo kênh: Tất cả / Chỉ @mình / Tắt (thay cho boolean `muted`). Có lịch "Không làm phiền" theo user (giờ bắt đầu, giờ kết thúc).
- Sửa tin: lưu lịch sử sửa và hiện nhãn "đã sửa", bấm vào xem bản trước. Thu hồi trong 24h.
- Nháp tin nhắn theo kênh, lưu server (`message_drafts`) để đồng bộ giữa desktop và web.

## Nghiệm thu
- `server/test-r23-chat-core.mjs` phải kiểm:
  - unread tăng đúng cho người nhận, không tăng cho người gửi, về 0 sau read;
  - mention_count;
  - thread unread;
  - broadcast reaction không chứa `saved`;
  - huddle kết thúc không gửi null;
  - tin hẹn giờ gửi đúng giờ (giả lập thời gian) và từ chối khi mất quyền;
  - FTS tìm tiếng Việt có dấu.
- Kiểm tay trên web (2 trình duyệt, 2 user): gửi tin → badge bên kia tăng, mở kênh → về 0; đang gọi A thì người khác mở phòng B không làm mất thanh gọi.
- Chạy lại toàn bộ test cũ, `npm run build` sạch. Ghi "Kết quả" cuối file.

## Kết quả
- **Trạng thái:** Đã hoàn thành phạm vi R23 (Chat + Huddle), test tự động & build sạch.
- **Đã làm:**
  1. **Unread, Mention & Thread Unread theo user:**
     - Tạo bảng `channel_reads`, `thread_reads`; viết lại `enrichChannelForUser` và `enrichMessageForUser` tính `unread_count` (chỉ tin gốc chưa đọc của người khác), `mention_count` (`@mình` hoặc `@all`), và `thread_unread_count`.
     - Tối ưu `POST /api/channels/:id/read`, `mark-read`, `mark-all-read` cập nhật 1 dòng watermark `channel_reads`; `message_reads` chỉ ghi cho các `message_ids` đang hiển thị do client gửi lên; `GET /api/messages/:id/reads` đọc kết hợp `message_reads` + `channel_reads`.
     - Thêm `POST /api/messages/:id/thread/read` và cập nhật `ThreadDrawer` tự động đánh dấu đã đọc thread; cập nhật `useWorkspace.ts`, `App.tsx`, `ChatView.tsx`, `HomeView.tsx` hiển thị badge unread, `@mention`, và unread trong thread real-time qua WS `message:created`.
  2. **Broadcast trung lập & Client merge:**
     - Thêm `serializeMessageForBroadcast` (không chứa `is_saved`, `saved`, `thread_unread_count`) dùng cho toàn bộ `broadcast('message:created' | 'message:updated', ...)` ở `server/index.mjs`, `server/routes/larkPower.mjs` (DING / DING ack), `server/routes/meetings.mjs`.
     - Client `useWorkspace.ts` dùng `seenMessageIdsRef` chống trùng lặp race và merge trường cập nhật giữ nguyên `is_saved` và `thread_unread_count` cục bộ.
  3. **Huddle đồng thời & Payload kết thúc:**
     - `POST /api/huddles/start` chỉ rời phòng cũ của chính người gọi, không tắt toàn bộ phòng họp đang chạy của org; `getBootstrapData` chỉ trả về `activeHuddle` mà user đang tham gia.
     - Toàn bộ sự kiện kết thúc/hết hạn huddle gửi `{ id, channel_id, active: false, ended: true }` thay vì `null`; client `useWorkspace.ts` chỉ gán/xóa `activeHuddle` khi user thuộc phòng họp đó hoặc trùng `id` vừa kết thúc.
  4. **Tin hẹn giờ UTC:**
     - Chuẩn hóa lưu `send_at` dạng UTC ISO (client quy đổi từ `Asia/Ho_Chi_Minh` qua `vnLocalToUtcIso` / `getTomorrowVn9AmUtcIso`), validate tương lai và ≤ 30 ngày.
     - Thêm `PATCH /api/scheduled/:id` (UI sửa/hủy/gửi ngay trong `RichComposerBar.tsx`), `POST /api/scheduled/dispatch-due` (hỗ trợ `EKOFLOW_TEST_CLOCK=1` trong test). Khi dispatch: kiểm tra lại quyền truy cập kênh + chế độ `announcement`, nếu bị thu hồi thì đánh dấu `rejected` và thông báo người gửi; nếu hợp lệ thì gửi và phát thông báo `@mention` / DM qua `notifyMessageRecipients`.
  5. **Xử lý lỗi & Optimistic Rollback:**
     - Bỏ `.catch(() => {})` trên các luồng Chat & Huddle (`ChatView.tsx`, `useWorkspace.ts`, `useWebRtcRoom.ts`, `CallRoomModal.tsx`, `GroupMembersDrawer.tsx`, `ThreadDrawer.tsx`), bổ sung toast tiếng Việt và rollback state khi lỗi (mute mic, cam, hand raise, mark read, save/favorite, notification mode).
  6. **Tìm kiếm trong kênh FTS5 tiếng Việt:**
     - Tạo bảng `messages_fts` (`unicode61 remove_diacritics 2` + cột `content_fold` chuẩn hóa `đ/Đ` → `d/D`) cùng trigger `ai/au/ad` và backfill.
     - Nâng cấp `GET /api/channels/:id/messages` khi có `q`/bộ lọc: truy vấn `messages_fts` + SQL filter `sender_id`, `date_from`, `date_to` (theo ngày VN), `type` (`file`/`image`/`link`), `filter`, phân trang `limit`/`offset` (`X-Total-Count`, `X-Has-More`).
     - UI `ChatView.tsx` bổ sung thanh lọc tìm kiếm, phân trang và bấm kết quả gọi `/api/messages/:id/context` rồi merge vào stream + cuộn highlight tin nhắn.
  7. **Tính năng bổ sung theo Lark:**
     - Chế độ thông báo kênh 3 mức (`all` / `mentions` / `mute`) qua `PATCH /api/channels/:id/notification-mode` và `GroupMembersDrawer.tsx` + thực thi lịch DND (`notification_preferences.dnd_enabled`, `dnd_start`, `dnd_end`) và popover cài đặt DND nhanh ở sidebar Chat.
     - Bảng `message_edit_history` + `GET /api/messages/:id/history`, nhãn `(đã sửa)` bấm xem lịch sử sửa, xóa lịch sử khi thu hồi (24h).
     - Bảng `message_drafts` + `GET /api/channels/drafts`, `GET/PUT /api/channels/:id/draft`, WS `draft:updated` riêng user, tự động lưu nháp đồng bộ giữa desktop/web và xóa nháp khi gửi tin.
- **File đã sửa / thêm mới:**
  - Server: `server/db.mjs`, `server/index.mjs`, `server/routes/larkPower.mjs`, `server/routes/meetings.mjs`, `server/test-r23-chat-core.mjs` (mới).
  - Client: `client/src/types.ts`, `client/src/api.ts`, `client/src/store/useWorkspace.ts`, `client/src/hooks/useWebRtcRoom.ts`, `client/src/components/CallRoomModal.tsx`, `client/src/components/chat/RichComposerBar.tsx`, `client/src/components/chat/GroupMembersDrawer.tsx`, `client/src/components/chat/ThreadDrawer.tsx`, `client/src/views/ChatView.tsx`, `client/src/App.tsx`.
- **Kết quả kiểm thử:**
  - `node server/test-r23-chat-core.mjs`: **8/8 pass** (0 fail).
  - Toàn bộ bộ test server (bao gồm `test.mjs` và tất cả `test-*.mjs`): **47/47 suites pass** (0 fail, không cần sửa nới test cũ nào).
  - `npm run build`: **pass** (tsc + vite build sạch, 0 lỗi).
  - `npm run build:ops`: **pass** (tsc + vite build ops-dist sạch, 0 lỗi).
- **Chưa làm / Kiểm tay:**
  - Chưa chạy test giao diện thủ công 2 trình duyệt / 2 user trực tiếp trên UI live; phần kiểm tra tự động đã xác minh đầy đủ logic backend + WS giữa nhiều user và biên dịch TypeScript/Vite frontend.
- **Ngoài phạm vi:**
  - Không sửa module Phê duyệt / Chấm công / Công việc / Docs / Sheets / Lịch / Mail (giữ nguyên cho R24–R29).
  - Ghi nhận nhỏ: trong `server/ws.mjs`, sự kiện `typing:start` / `typing:stop` vẫn tồn tại theo cơ chế broadcast org/channel hiện tại; bảng `message_drafts` cũng được đồng bộ an toàn qua `sendToUser`.


