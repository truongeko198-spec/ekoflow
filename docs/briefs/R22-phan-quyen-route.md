# R22 — Khoá phân quyền từng route (làm sau R21)

Vai trò: bạn là đội code, tôi là CEO duyệt. Round này **chỉ** sửa phân quyền phía server và phạm vi broadcast. Không thêm tính năng, không đổi UI (trừ hiện lỗi 403 cho người dùng).

## Vấn đề (đã soát code, có số dòng)

Nhiều route chỉ tìm bản ghi theo `id`, không kiểm tra org/chủ sở hữu/thành viên. Người trong org khác hoặc người không liên quan đoán id là sửa/xoá/đọc được.

### Lịch
- `PATCH /api/calendar/:id`, `DELETE /api/calendar/:id` (server/index.mjs ~4187-4213): không check org, không check người tạo.
- Broadcast xoá sự kiện `{id, deleted:true}` (~4212) không có `org_id` → đi tới mọi org.
- `GET /api/calendar` (~4076-4094): query `checkins`/leaveDays không lọc `org_id` → lộ ngày nghỉ org khác.
- RSVP (server/routes/commsPro.mjs ~207): không yêu cầu người RSVP là attendee.

### Mail
- `PATCH /api/mail/:id` (~3554), `DELETE /api/mail/:id` (~3593), `POST /api/mail/:id/share-to-chat` (~3613), `/to-task` (~3651): chỉ tìm theo id, thiếu `owner_user_id`.
- `PATCH /api/mail/:id` cho đổi tuỳ ý `folder='sent'`/`scheduled_at` → bỏ qua luồng gửi. Chỉ cho phép đổi: `folder` trong {inbox, archive, trash, spam, drafts}, `is_read`, `starred`, `labels`. Hẹn giờ gửi chỉ qua route gửi.
- Broadcast `mail:created/updated/deleted` gửi nguyên nội dung mail tới cả org (client: client/src/store/useWorkspace.ts ~522-525). Phải gửi riêng cho `owner_user_id` (dùng cơ chế gửi theo user của ws.mjs; nếu chưa có thì thêm `broadcastToUser`). Client bỏ refetch `/api/mail?folder=inbox` mỗi event; cập nhật state cục bộ.

### Chat
- `POST /api/channels/:id/read` (~1094): không auth/không `canAccessChannel`.
- `PATCH /api/messages/:id` (~1323) pin/sửa; `POST /api/messages/:id/reactions` (~1519); `POST /api/messages/:id/recall` (~1339): thiếu `canAccessChannel`. Sửa nội dung: chỉ người gửi. Thu hồi: người gửi trong 24h, hoặc admin nhóm. Không cho sửa tin đã thu hồi.
- `GET /api/channels/:id/scheduled` (~4239): thiếu `canAccessChannel`, và chỉ trả tin hẹn giờ của chính người gọi.
- DING (server/routes/larkPower.mjs ~270-312): chỉ người gửi tin mới DING được; giới hạn 5 lần/giờ/người.
- Thông báo nhóm (larkPower.mjs ~329-344): chỉ owner/admin nhóm.

### Cuộc họp / gọi
- `GET /api/huddles`, `GET /api/huddles/:id`, `/join` (server/routes/meetings.mjs ~137, 150, 329): huddle gắn channel → user phải `canAccessChannel`; gắn sự kiện lịch → phải là attendee/người tạo.
- `/state`, `/reaction` (~395, 415), `/recording` upload + list (~1012, 1045): phải là participant.
- `rtc:join` trong server/ws.mjs ~279-300: kiểm tra user nằm trong `participants_json`.

### Công việc / OKR
- Task CSV export (index.mjs ~1617): lọc org.
- Comments/timer/time-logs (~2335, 2351, 2374), dependencies (workPro.mjs ~222), link-task (~349): check task thuộc org người gọi.
- Bulk tasks (~1886): `assignee` phải thuộc org; bulk `done` phải tôn trọng chặn phụ thuộc như `PATCH /tasks/:id` (workPro.mjs ~254).
- `PATCH /api/tasks/:id` (~1935): validate enum `status`, `priority`, định dạng `due_date`; `project_id` thuộc org.
- `PATCH /api/okrs/:id` (~3017): check org; trả về bản có `progress` (dùng `okrWithProgress`).

### Phê duyệt / Chấm công / Admin
- `/api/approvals/export/csv` (~2576): chỉ trả đơn mà user là người tạo/người duyệt/CC; admin xem hết.
- Shift assign (workflows.mjs ~1187), leave-balance PATCH (~1090), roster PUT (attendanceGroups.mjs ~544): `user_id`, `shift_id` phải thuộc org. Shift GET counts (~1105) lọc org.
- Đổi role (index.mjs ~389): validate `role_key` tồn tại; không tự hạ quyền mình; không hạ admin cuối cùng; role theo org (bảng membership), không ghi đè `users.role_key` toàn cục nếu đã có membership theo org.
- User do admin tạo (~339): không mặc định mật khẩu `123456`. Sinh mật khẩu tạm ngẫu nhiên, trả về một lần cho admin, cờ `must_change_password=1`, đăng nhập lần đầu bắt đổi.
- `nudge-bottlenecks` (server/routes/pulse.mjs ~378): chỉ manager/admin.

## Cách làm
1. Viết helper dùng chung (ví dụ `server/utils/guards.mjs`): `requireOrgRow(table, id, orgId)`, `requireChannelAccess(userId, channelId)`, `requireHuddleMember(...)`. Mọi route trên gọi helper, trả 404 khi khác org (không để lộ tồn tại), 403 khi cùng org nhưng không có quyền.
2. Không đổi format response thành công, để client cũ vẫn chạy.
3. Client: chỗ nào gọi các route này mà đang `.catch(() => {})` thì hiện toast lỗi tiếng Việt khi 403/404.

## Nghiệm thu (bắt buộc)
- Tạo `server/test-r22-route-permissions.mjs` theo khuôn `test-r19-*.mjs` (server tạm, DB tạm). Tạo 2 org (A, B) + 2 user cùng org A (chủ, người lạ). Với **mỗi** route ở trên: người org B nhận 404, người lạ cùng org nhận 403, chủ vẫn 200.
- Test broadcast mail: socket user khác cùng org không nhận `mail:*`.
- Chạy lại toàn bộ test cũ: `node server/test.mjs` và tất cả `server/test-r*.mjs`; ghi kết quả pass/fail vào cuối file này (mục "Kết quả").
- `npm run build` (client) không lỗi TypeScript.

## Kết quả
- **Trạng thái**: Hoàn thành R22 + sửa 2 test cũ (`test-base-v2.mjs`, `test-p0-vault-encryption.mjs`), đã chạy toàn bộ **46/46** bộ test + `npm run build` + `npm run build:ops`.

### Helper guards dùng chung & Hạ tầng Auth/WS
- Tạo mới `server/utils/guards.mjs`: `isUserInOrg`, `requireOrgRow`, `requireChannelAccess`, `isChannelGroupAdmin`, `canAccessHuddle`, `requireHuddleMember`, `computeOkrWithProgress`.
- `server/ws.mjs`: đưa `mail:created`, `mail:updated`, `mail:deleted` vào `USER_SCOPED_EVENTS`; export `broadcastToUser`; `broadcast()` chỉ gửi đúng `targetUserId` (nếu thiếu `userId` thì return, không rò ra org); `rtc:join` kiểm tra huddle tồn tại, cùng org và user nằm trong `participants_json`.
- `server/auth.mjs`: `validateSessionToken()` ưu tiên resolve `role_key` theo từng org từ `organization_members`; `requireAuth()` ép người dùng có `must_change_password` phải qua `/api/auth/change-password` (trả 403 `MUST_CHANGE_PASSWORD` ở các API khác).

### Danh sách route & client đã khoá / sửa
- **Lịch** (`server/index.mjs`, `server/routes/commsPro.mjs`):
  - `GET /api/calendar`: lọc `leaveDays` trong `checkins` theo thành viên thuộc `orgId`.
  - `PATCH /api/calendar/:id`, `DELETE /api/calendar/:id`: dùng `requireOrgRow` (404 khác org) + chỉ người tạo hoặc Admin (403); `DELETE` broadcast `{ id, org_id, deleted: true }, null, { orgId }`.
  - `GET /api/calendar/:id/rsvps`, `POST /api/calendar/:id/rsvp`, `POST /api/calendar/:id/meeting-minutes`: kiểm tra sự kiện thuộc org (`requireOrgRow` -> 404); giữ kiểm tra danh sách khách mời/người tạo cho RSVP (`403`).
- **Mail** (`server/index.mjs`, `server/mailGateway.mjs`, `server/routes/larkDesktop.mjs`, `client/src/store/useWorkspace.ts`, `client/src/views/MailView.tsx`):
  - `PATCH /api/mail/:id`, `DELETE /api/mail/:id`, `POST /api/mail/:id/share-to-chat`, `POST /api/mail/:id/to-task`, `POST /api/mail/:id/send-now`: kiểm tra org (404) + `owner_user_id` qua `requireOwnedEmail` (403).
  - `PATCH /api/mail/:id`: chặn `scheduled_at` và chỉ cho đổi `folder` trong `{inbox, archive, trash, spam, drafts}` (`400`); chỉ cho sửa nội dung trên `drafts`; hỗ trợ `is_read`, `is_starred`/`starred`, `labels`.
  - Toàn bộ broadcast `mail:*` truyền `options.userId` (kèm `was_unread`/`owner_user_id`); `useWorkspace.ts` và `MailView.tsx` cập nhật state & `unreadMailCount` cục bộ qua custom event `ekoflow:mail-event`, không refetch `/api/mail` toàn cục mỗi WS event.
- **Chat** (`server/index.mjs`, `server/routes/larkPower.mjs`):
  - `POST /api/channels/:id/read`: kiểm tra `requireChannelAccess` (`404`/`403`).
  - `PATCH /api/messages/:id`: `requireChannelAccess`; chặn sửa tin đã thu hồi (`400`); sửa `content` chỉ cho người gửi (`403`).
  - `POST /api/messages/:id/recall`: `requireChannelAccess`; chỉ người gửi trong vòng 24h hoặc chủ/admin nhóm (`isChannelGroupAdmin`).
  - `DELETE /api/messages/:id`, `POST /api/messages/:id/reactions`: kiểm tra `requireChannelAccess`.
  - `GET /api/channels/:id/scheduled`: kiểm tra `requireChannelAccess` và chỉ trả bản ghi của chính `req.user.id`.
  - `POST /api/lark-power/messages/:id/ding`, `POST /api/lark-power/messages/:id/ding-ack`: `requireChannelAccess`; DING chỉ cho người gửi (`403`) và giới hạn 5 lần/giờ/người (`429`).
  - `PUT /api/lark-power/channels/:id/announcement`: `requireChannelAccess` + chỉ chủ/admin nhóm (`403`).
- **Cuộc họp / Gọi** (`server/routes/meetings.mjs`, `server/ws.mjs`):
  - `GET /api/huddles`, `GET /api/huddles/:id`, `POST /api/huddles/:id/join`, `POST /api/huddles/start`: phân giải `resolvedChannelId` đúng org (fix lỗi mặc định `'ch-general'` khi startup khác tạo cuộc gọi); kiểm tra quyền kênh hoặc attendee lịch (`canAccessHuddle`).
  - `PATCH /api/huddles/:id/state`, `POST /api/huddles/:id/reaction`, `POST /api/huddles/:id/recording`, `GET /api/huddles/:id/recordings`, `GET /api/huddles/recordings/:recId/stream`: bắt buộc participant (`requireHuddleMember` -> `404`/`403`; tự xóa file upload tạm nếu từ chối).
- **Công việc / OKR** (`server/index.mjs`, `server/routes/workPro.mjs`):
  - `GET /api/projects`, `POST /api/projects`, `GET /api/tasks/export/csv`: cô lập theo `orgId`.
  - `POST /api/tasks/:id/comments`, `POST /api/tasks/:id/timer/toggle`, `POST /api/tasks/:id/time-logs`, `GET/POST/DELETE /api/tasks/:id/dependencies*`, `PATCH /api/tasks/:id` (blocker guard), `POST /api/okrs/:id/link-task`: kiểm tra `requireOrgRow` trên task (`404`).
  - `POST /api/tasks/bulk`: kiểm tra `assignee` thuộc org (`isUserInOrg` -> `400`) và tôn trọng chặn phụ thuộc khi bulk `done` (`409`).
  - `PATCH /api/tasks/:id`: validate enum `status`/`priority`, định dạng ISO `due_date` (`400`) và `project_id` thuộc org (`requireOrgRow` -> `404`).
  - `PATCH /api/okrs/:id`: kiểm tra `requireOrgRow` (`404`), chỉ chủ OKR hoặc Quản lý/Admin (`403`), trả về đầy đủ `progress` và `linked_tasks` qua `computeOkrWithProgress`.
- **Phê duyệt / Chấm công / Admin / Pulse** (`server/index.mjs`, `server/routes/workflows.mjs`, `server/routes/attendanceGroups.mjs`, `server/routes/pulse.mjs`):
  - `GET /api/approvals/export/csv`: nhân sự thường chỉ xuất đơn là người tạo/người duyệt/CC; Admin xuất toàn org.
  - `PATCH /api/attendance/leave-balances/:userId`, `POST /api/attendance/shifts/assign`, `PUT /api/attendance/groups/:id/roster`, `GET /api/attendance/shifts`, `GET /api/attendance/leave-balances?all=1`: validate `user_id` & `shift_id` thuộc org (`404`), lọc số liệu theo org.
  - `PATCH /api/admin/users/:id/role`: kiểm tra `role_key` tồn tại (`400`), cấm tự hạ quyền/tự khóa (`400`), cấm hạ quyền/khóa admin cuối cùng của org (`400`), ghi nhận role theo từng org trong `organization_members` không đè role toàn cục khi user ở org khác.
  - `POST /api/admin/users`: bỏ mật khẩu mặc định `123456`; khi không truyền password tự sinh `temp_password` ngẫu nhiên trả về một lần cho admin kèm `must_change_password = 1`.
  - `POST /api/pulse/nudge-bottlenecks`: chỉ Quản lý hoặc Admin (`403` cho member/guest).
- **Client UI Error Toast**: thay `.catch(() => {})` trên các thao tác chạm R22 (`CallRoomModal.tsx`, `CalendarView.tsx`, `MailView.tsx`, `ChatView.tsx`, `useWorkspace.ts`) bằng hiển thị thông báo lỗi tiếng Việt hoặc `console.error`.

### Kết quả kiểm thử & Build
- **`node server/test-r22-route-permissions.mjs`**: **6/6 PASS** (đầy đủ 6 nhóm route Lịch, Mail + WS user-only, Chat + DING 5/h + Recall 24h, Huddles + `rtc:join`, Tasks/OKR, Approvals/Attendance/Admin/Pulse).
- **Toàn bộ 46 bộ test trong `server/` (`node server/test.mjs` + `test-r1`..`test-r22` + toàn bộ `test-*.mjs` khác)**: **46/46 PASS, 0 FAIL**.
- **Test cũ được sửa & lý do**:
  1. `server/test-base-v2.mjs` (lệch từ trước R21): dùng temp DB cô lập và cập nhật template automation thành `'Đã thêm chiến dịch mới: {{f_title}}'` đúng chuẩn `interpolateBaseRecordTemplate` R18.
  2. `server/test-p0-vault-encryption.mjs` (lệch từ trước R21): query thêm key có prefix org `('org-ekotech:gemini_api_key', 'gemini_api_key')` trong `bot_settings` (vẫn kiểm chặt mã hóa `ekov1:` và không lộ plaintext).
  3. `server/test-m7-brand-rtc-backend.mjs`: gọi `POST /api/huddles/:id/join` cho peer thứ 2 trước khi gửi WS `rtc:join` vì R22 bắt buộc membership trong `participants_json`.
  4. `server/test-r14-multi-startup-mesh.mjs`: cho `founderA` đổi mật khẩu tạm qua `/api/auth/change-password` sau khi reset mật khẩu (`must_change_password === true`) vì R22 khóa toàn bộ API khác đến khi đổi mật khẩu xong.
  5. `server/test-security-auth.mjs`: đọc `temp_password` trả về từ `POST /api/admin/users` (thay cho `'123456'`) và kiểm tra không cho đăng nhập bằng `'123456'`.
- **Build**: `npm run build` (`tsc -b && vite build`) **PASS (0 lỗi TypeScript)**; `npm run build:ops` **PASS**.

### Ngoài phạm vi
- Không có hạng mục nào bị làm lấn sang R23. Một số `.catch(() => {})` của Clipboard API hoặc phát âm thanh/video nội bộ ở view khác ngoài phạm vi R22 được giữ nguyên để không mở rộng thay đổi UI ngoài brief.


