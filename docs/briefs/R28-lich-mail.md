# R28 — Lịch & Mail đạt mức Lark

Vai trò: đội code. Chỉ Calendar + Mail. Làm sau R27.

## Lịch
1. Mô hình thời gian: event đang lưu `event_date` + `start_time` + `end_time` thô (index.mjs ~4149-4172).
   - Chuyển sang `start_at`/`end_at` ISO UTC + `timezone` (mặc định Asia/Ho_Chi_Minh), thêm cờ `all_day`. Cho phép sự kiện nhiều ngày và qua đêm.
   - Migrate dữ liệu cũ (coi giờ cũ là giờ VN).
   - Client validate end > start; `handleSaveEvent` (CalendarView.tsx ~212-232) phải có try/catch và toast.
2. Lặp lại kiểu RRULE (ngày, tuần theo thứ, tháng theo ngày hoặc theo thứ-n, năm; kết thúc theo số lần hoặc ngày).
   - Có ngoại lệ: sửa/xoá "chỉ lần này", "lần này và sau", "tất cả".
   - Bung occurrence phía server theo khoảng ngày được hỏi.
3. Tải theo khoảng: `GET /api/calendar?from&to` thay cho theo tháng, để tuần vắt qua 2 tháng không mất sự kiện (CalendarView ~446).
4. Mời và phản hồi:
   - tạo/sửa sự kiện thì gửi thông báo và tin bot cho attendee, có nút Tham gia / Có thể / Từ chối ngay trong chat;
   - người tạo thấy tổng hợp phản hồi;
   - RSVP chỉ dành cho attendee (R22 đã khoá).
5. Nhắc: mỗi sự kiện có danh sách nhắc (5/15/30 phút, 1 ngày), worker gửi thông báo và push.
6. Phòng họp:
   - danh mục phòng (tên, sức chứa, thiết bị), thay chuỗi cứng "Phòng họp A" (CalendarView ~106);
   - chặn đặt trùng; xem lịch trống của phòng.
7. Quyền riêng tư sự kiện (Công khai / Chỉ hiện bận / Riêng tư). Xem lịch người khác và lịch nhóm, có lớp phủ free/busy.
8. `.ics`:
   - xuất kèm TZID, ATTENDEE, VALARM, RRULE;
   - có link đăng ký (subscribe) lịch cá nhân, dạng token bí mật;
   - nhập `.ics`.

## Mail
1. Nhãn: trình quản lý nhãn (tên, màu), sidebar có nhãn, lọc theo nhãn, gán nhiều nhãn. Bỏ gán cứng 'Quan trọng'/'Nội bộ' (MailView.tsx ~484, 503).
2. Quy tắc lọc chạy ở server khi mail về (mailGateway.mjs), dùng bảng `email_rules` có sẵn (commsPro.mjs ~293-337). Giữ nút "Áp dụng ngay" cho mail cũ nhưng cũng chạy ở server.
3. Hoàn tác gửi: gửi xong có 10 giây (cấu hình được 5/10/20/30) để huỷ. Mail chờ ở trạng thái `outbox`, hết thời gian mới đẩy đi.
4. Tìm kiếm có toán tử `from:`, `to:`, `subject:`, `has:attachment`, `before:`, `after:`, `is:unread`, `label:`. Server dùng FTS5.
5. Hoãn (snooze) mail tới một thời điểm; ghim mail.
6. Mail có lời mời `.ics`: hiện thẻ sự kiện, có nút "Thêm vào lịch" và RSVP.
7. Chữ ký theo tài khoản mail (đã có thì kiểm lại cho chạy đúng khi trả lời và chuyển tiếp).

## Nghiệm thu
- `server/test-r28-calendar-mail.mjs` phải kiểm:
  - sự kiện lặp mỗi thứ Hai, xoá "chỉ lần này" thì các lần khác vẫn còn;
  - tuần vắt tháng trả đủ sự kiện;
  - đặt phòng trùng bị 409;
  - attendee nhận thông báo, người ngoài RSVP bị 403;
  - nhắc 15 phút được gửi (giả lập thời gian);
  - rule server gán nhãn mail mới;
  - undo send trong 10 giây thì mail không gửi;
  - tìm `from:` + `has:attachment`.
- Chạy lại test cũ (`test-p2-mail-2way`, `test-r4`, `test-r9`, `test-r10`, `test-m5`…), `npm run build` sạch. Ghi "Kết quả".

## Kết quả

### Phần A (Lịch) — Đã hoàn thành

- **DB Schema & Migration dữ liệu cũ (`server/db.mjs`)**:
  - Bổ sung cột `start_at`, `end_at`, `timezone`, `all_day`, `rrule`, `exdates_json`, `recurrence_parent_id`, `recurrence_instance_start`, `reminders_json`, `room_id`, `visibility` cho bảng `calendar_events`.
  - Tạo bảng `meeting_rooms` (seed sẵn 3 phòng họp theo tổ chức qua `ensureOrgMeetingRooms`) và `calendar_subscriptions` kèm các index `idx_calendar_org_start`, `idx_calendar_room_start`, `idx_meeting_rooms_org`.
  - `migrateLegacyCalendarEvents(db)` migrate toàn bộ dòng lịch cũ thiếu `start_at`/`end_at` theo múi giờ Việt Nam (`UTC+7`, xử lý ca qua đêm `end_time <= start_time` sang ngày hôm sau) — không lệch 7 tiếng.
- **Engine lịch & API (`server/utils/calendarEngine.mjs`, `server/index.mjs`, `server/routes/commsPro.mjs`, `server/pushEngine.mjs`, `server/routes/notifications.mjs`)**:
  - Hỗ trợ `start_at`/`end_at` UTC, `all_day`, validation `end > start` (400), sự kiện qua nửa đêm và nhiều ngày.
  - Mở rộng `RRULE` (`DAILY`, `WEEKLY` + `BYDAY`, `MONTHLY` + `BYMONTHDAY`/ordinal `BYDAY`, `YEARLY`, `COUNT`/`UNTIL`) + ngoại lệ `scope`: `single` (`exdates` + detached exception), `following` (tách chuỗi + `truncateRruleBefore`/`adjustRruleForSplit`), `all`.
  - `GET /api/calendar?from&to` (kèm `user_ids`, `room_id`), giữ nguyên tuần vắt qua ranh giới tháng.
  - Danh mục phòng họp `/api/calendar/rooms`, lịch phòng `/schedule`, chặn đặt trùng `409 Conflict`.
  - Mời họp gửi thông báo + thẻ Bot DM riêng tư (`card_type: 'event'`), RSVP (`Tham gia`/`Có thể`/`Từ chối`) với tổng hợp trạng thái, chặn `403` người không được mời.
  - Nhắc giờ (`[5, 15, 30, 60, 1440]` phút) có dedup theo `(eventKeyId, start_at, triggeredRem, uid)` và bỏ qua người đã `declined`.
  - Quyền riêng tư `public` / `busy_only` / `private`: ẩn tiêu đề thành `"Bận"` (`masked: true`, xoá mô tả/địa điểm/khách mời) cho người ngoài cuộc trên cả `/api/calendar` lẫn `/api/calendar/availability`.
  - Xuất `.ics` có `VTIMEZONE` `Asia/Ho_Chi_Minh`, `RRULE`, `ATTENDEE`, `VALARM`, URL subscribe bí mật `/api/calendar/subscribe/:token.ics` (kèm rotate token) và nhập `/api/calendar/import.ics`.
- **Giao diện (`client/src/views/CalendarView.tsx`, `client/src/components/SkillCardMessage.tsx`, `client/src/api.ts`, `client/src/types.ts`)**:
  - Thiết kế lại `CalendarView` hỗ trợ tải khoảng `from`/`to`, sự kiện nhiều ngày/qua đêm, `all_day`, lặp `RRULE` + modal chọn phạm vi `single`/`following`/`all`, chọn nhiều mức nhắc, quản lý & xem lịch phòng họp, chồng lịch đồng nghiệp/nhóm có che `"Bận"`, nhập/xuất/subscribe `.ics`, xử lý lỗi bằng toast tiếng Việt.
  - Bổ sung nút RSVP trực tiếp trên thẻ mời họp trong Chat (`SkillCardMessage.tsx`).
- **Kiểm thử & Build**:
  - `npx.cmd tsc --noEmit` (client): sạch lỗi (exit 0).
  - `node server/test-r28-calendar-mail.mjs`: **8/8 pass** (C1 migration + qua đêm VN + all_day + validation 400; C2 RRULE + single/following/ordinal; C3 tuần giao tháng; C4 phòng họp + 409 trùng + schedule; C5 Bot DM RSVP + 403; C6 nhắc giờ 15p + dedup + bỏ qua declined; C7 private/busy_only -> `"Bận"`; C8 `.ics` VTIMEZONE/VALARM/subscribe/rotate/import).
  - Toàn bộ **52/52 file test server** (`server/test.mjs` + 51 file `server/test-*.mjs`, gồm `test-m5`, `test-r2`, `test-r5`, `test-wave2`): **PASS (0 failed)**.
  - `npm.cmd run build` & `npm.cmd run build:ops`: thành công (exit 0).

### Phần B (Mail) — Đã hoàn thành

- **DB Schema, Cô lập dữ liệu & FTS5 tiếng Việt (`server/db.mjs`)**:
  - Bổ sung cột `send_after`, `snoozed_until`, `is_pinned`, `ics_raw`, `ics_event_json`, `linked_calendar_event_id` cho `emails`; tạo bảng `mail_labels` và `mail_user_prefs` (cấu hình `undo_send_seconds`), kèm cột `account_id`, `apply_on_reply`, `apply_on_forward` cho `email_signatures` và index `idx_emails_org_owner_created`, `idx_emails_snoozed`, `idx_emails_send_after`, `idx_mail_labels_org_user`.
  - Tạo bảng ảo FTS5 `emails_fts` (`unicode61 remove_diacritics 2` + `text_fold` chuyển `đ/Đ -> d/D`), đồng bộ trigger insert/update/delete và tự động đánh chỉ mục lại thư cũ trong `rebuildFts5Index()` — giữ nguyên toàn bộ thư cũ trong DB.
  - Bắt buộc lọc `COALESCE(org_id, 'org-ekotech') = ?` kết hợp `owner_user_id` trên `/api/mail` và `/api/mail/threads/:threadId`.
- **Engine Mail & Gateway (`server/utils/mailEngine.mjs`, `server/mailGateway.mjs`, `server/routes/mailGateway.mjs`, `server/routes/commsPro.mjs`, `server/index.mjs`)**:
  - Quản lý nhãn `/api/mail/labels` (tạo/sửa tên & màu/xoá), lọc `folder=label:<name>` hoặc `?label=`, gán nhiều nhãn trên từng thư.
  - Quy tắc lọc `email_rules` chạy trực tiếp phía server qua `applyMailRulesToEmail` cả khi gửi/nhận nội bộ (`deliverEmailCopiesAndExternal`), nhận webhook/IMAP bên ngoài (`ingestExternalEmail`), lẫn nút "Áp dụng ngay" (`POST /api/mail/rules/apply`), hỗ trợ trường `subject/sender/to/body` và hành động `label/archive/star/mark_read/pin/spam/folder`.
  - Hoàn tác gửi (`Undo Send`): cấu hình `0/5/10/20/30` giây (`GET/PUT /api/mail/preferences`, mặc định 10s), thư giữ ở trạng thái `outbox` / `undo_pending` kèm bộ đếm thời gian đẩy đi, cho phép `POST /api/mail/:id/cancel-send` đưa về `drafts` (trả `409` nếu đã gửi) hoặc `POST /api/mail/:id/send-now` đẩy ngay.
  - Tìm kiếm với toán tử `from:`, `to:`, `subject:`, `has:attachment`, `before:`, `after:` (theo ngày VN UTC+7), `is:unread/read/starred/pinned/snoozed`, `label:` kết hợp truy vấn từ khoá tiếng Việt trên `emails_fts`.
  - Hoãn thư (`POST /api/mail/:id/snooze` + `wakeDueSnoozedEmails` & `POST /api/mail/run-maintenance`) và ghim thư (`is_pinned`, tự động xếp lên đầu danh sách).
  - Lời mời `.ics` trong mail (`extractIcsInvite` từ `ics_raw` / đính kèm / nội dung): hiển thị thẻ sự kiện, `POST /api/mail/:id/ics/add-to-calendar` (idempotent, nối thẳng `calendar_events`) và `POST /api/mail/:id/ics/rsvp` (đồng bộ `calendar_rsvps` & thông báo người mời).
  - Chữ ký theo từng tài khoản (`account_id`, `apply_on_reply`, `apply_on_forward`, `PATCH /api/mail/signatures/:id`).
- **Giao diện Client (`client/src/views/MailView.tsx`, `client/src/components/mail/LarkMailComposer.tsx`, `client/src/api.ts`, `client/src/api/commsExt.ts`, `client/src/types.ts`)**:
  - Bỏ gán cứng `'Quan trọng'` / `'Nội bộ'` khi soạn thư; bổ sung trình quản lý Nhãn (màu, số lượng, lọc), thanh chèn toán tử tìm kiếm, thông báo đếm ngược Hoàn tác gửi, nút Ghim / Hoãn (presets giờ VN + chọn giờ tuỳ chỉnh), thẻ `.ics` có "Thêm vào lịch" + RSVP, chèn/đổi chữ ký theo tài khoản khi soạn mới / Trả lời tất cả / Chuyển tiếp / Trả lời nhanh.
- **Kiểm thử & Build**:
  - `npx.cmd tsc --noEmit` (client): sạch lỗi (exit 0).
  - `node server/test-r28-calendar-mail.mjs`: **15/15 pass** (C1–C8 Lịch + M1–M7 Mail: nhãn & thư cũ & cô lập, rule server khi mail về + `/rules/apply`, undo send 10s cancel vs flush, tìm kiếm `from:` + `has:attachment` + toán tử + FTS5 tiếng Việt, pin + snooze + wake, lời mời `.ics` add-to-calendar & RSVP, chữ ký theo tài khoản).
  - Toàn bộ **52/52 file test server** (`server/test.mjs` + 51 file `server/test-*.mjs`, gồm `test-p2-mail-2way` 5/5, `test-r4-lark-mail-pro` 5/5, `test-r7` 7/7, `test-r8` 7/7, `test-r9` 5/5, `test-r10` 4/4, `test-m5` 4/4): **PASS (0 failed)**.
  - `npm.cmd run build` (2166 modules) & `npm.cmd run build:ops` (1592 modules): thành công (exit 0).

