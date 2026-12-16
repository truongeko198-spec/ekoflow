# R21 — Vá lỗ đăng nhập & rò rỉ dữ liệu giữa org (khẩn)

Vai trò: bạn là đội code, tôi là CEO duyệt. Round này chỉ vá bảo mật phía server và phạm vi broadcast. Không thêm tính năng, không đổi giao diện (trừ việc ẩn nút demo khi tắt).

## 1. Đăng nhập
- `POST /api/auth/demo-switch` (server/routes/auth.mjs ~59-76): cấp phiên cho bất kỳ `user_id` mà không cần mật khẩu, còn seed `allow_demo_switch: true` (server/db.mjs ~2970).
  - Mặc định TẮT. Chỉ bật khi env `EKOFLOW_DEMO=1` VÀ request từ 127.0.0.1.
  - Không bao giờ cho switch sang user có quyền admin.
  - Client LoginView.tsx (~14-18, 496-510) chỉ hiện các nút demo khi `/api/health` báo `demo:true`.
- `POST /api/auth/google` (auth.mjs ~251-271): không `GOOGLE_CLIENT_ID` hoặc không `id_token` → trả 400, KHÔNG đăng nhập theo email trong body. Nhánh có token: bắt buộc `email_verified === true` và `aud === GOOGLE_CLIENT_ID`.

## 2. Cloud Drive
- `/api/cloud/overview` (server/index.mjs ~438-457): đang trả file + share token của MỌI org. Lọc theo org người gọi. Share token chỉ trả cho chủ file.
- Các route theo file id (~657-760, 790-826): content, versions, save-text, restore, PATCH, DELETE, share. Cần check file thuộc org (khác org → 404). Sửa/xoá/share chỉ cho chủ file, admin, hoặc người được chia sẻ quyền sửa.
- Tải qua link share công khai (~841-855):
  - không cho tải file đã `trashed`;
  - giới hạn 5 lần sai mật khẩu / 15 phút / IP + token.

## 3. Docs / Sheets / Base
- Broadcast `doc:created`/`doc:updated` (index.mjs ~2515-2519) đang gửi nguyên doc (kèm blocks) cho cả org, bỏ qua `docAccessLevel`.
  - Chỉ gửi metadata (id, title, updated_at, owner), và chỉ tới người có quyền xem.
  - Client (useWorkspace.ts ~467-473) không chèn doc mình không có quyền.
- `knowledgePro.mjs ~113`: visibility `org` mặc định cho cả org quyền `edit`. Đổi thành:
  - org → `view`;
  - `edit` chỉ cho chủ doc, người được chia sẻ edit, và admin.
  - Doc cũ đang `org`: thêm cột `org_access` (`view`|`edit`), migrate doc cũ thành `edit` để không phá thói quen hiện tại; doc mới mặc định `view`.
- `DELETE /api/docs/:id` (~2560): chỉ chủ doc hoặc admin. Đổi sang xoá mềm (`deleted_at`), thùng rác giữ 30 ngày, có route khôi phục.
- `/api/sheets` (~3695-3765): thêm `owner_id` + visibility như docs. Guest không sửa/xoá được. Phòng Yjs sheet (ws.mjs ~80-84) phải check sheet tồn tại và người dùng có quyền.
- Base:
  - `POST /api/base/tables/:id/records` (~3866) thiếu check org và đang cho guest ghi;
  - `POST /base/tables` (~3774) và `PATCH /base/tables/:id` cũng chưa check guest/quyền;
  - broadcast `base:updated` phải kèm `orgId` ở tham số `options` (tham số thứ 4).

## 4. Tìm kiếm
- `/api/search` (index.mjs ~4356) và `/api/search/unified` (server/routes/platformEnterprise.mjs ~234): kết quả tin nhắn phải qua `canAccessChannel`, kết quả docs phải qua `docAccessLevel`. Không lộ tiêu đề hay đoạn trích của kênh riêng, DM hoặc doc private.

## 5. Broadcast sai phạm vi
- `server/routes/larkPower.mjs` (~87, 121, 134, 157, 178, 224, 256) đang gọi `broadcast('moments:updated', { orgId })`, tức là để orgId trong payload. Phải truyền ở `options.orgId` (xem chữ ký `broadcast` trong ws.mjs ~583). Rà toàn repo mọi lời gọi `broadcast(` thiếu `orgId` ở options, liệt kê và sửa hết.
- Client thêm handler `moments:updated`, `lingo:updated` để reload danh sách.

## Nghiệm thu
- Tạo `server/test-r21-auth-tenant.mjs` theo khuôn `test-r19-*.mjs`. Tạo 2 org A/B. Kiểm tra:
  - demo-switch bị chặn khi không bật env;
  - google login không token → 400;
  - user B gọi `/cloud/overview` không thấy file của A;
  - user B đọc/sửa/xoá file, doc, sheet, base record của A → 404;
  - user cùng org A nhưng không có quyền: sửa doc private → 403, xoá doc → 403;
  - search không trả tin nhắn của kênh riêng mà user không ở trong;
  - socket user B không nhận `doc:*`, `base:updated`, `moments:updated` của A.
- Chạy lại `node server/test.mjs` và mọi `server/test-r*.mjs`. Test cũ nào fail vì đổi hành vi có chủ đích thì sửa test và ghi lý do.
- `npm run build` sạch lỗi TypeScript.
- Ghi vào mục "Kết quả" bên dưới: danh sách lời gọi broadcast đã sửa, số test pass/fail.

## Kết quả
- **Trạng thái**: Hoàn thành R21 (đã chạy test + `npm run build` + `npm run build:ops`).

### File đã sửa / tạo mới
- **Server**:
  - `server/db.mjs`: đặt mặc định `allow_demo_switch: false`; bổ sung `org_id` trên `cloud_folders`, `cloud_files`, `cloud_upload_sessions`; bổ sung `org_access` (migrate doc/sheet cũ `'org'` thành `'edit'`, mặc định doc/sheet mới `'view'`) và `deleted_at` trên `docs`; bổ sung `visibility` trên `spreadsheets`; lọc `getBootstrapData()` theo `deleted_at IS NULL`, `docAccessLevel`, `sheetAccessLevel`.
  - `server/routes/auth.mjs`: tắt mặc định `POST /api/auth/demo-switch` (chỉ bật khi `EKOFLOW_DEMO=1`, `DISABLE_DEMO_SWITCH !== '1'` và request loopback 127.0.0.1/::1; luôn trả 403 nếu đích là admin); tắt `local_google_sandbox`; `POST /api/auth/google` thiếu `GOOGLE_CLIENT_ID` hoặc thiếu `id_token` trả `400`, bắt buộc `aud === GOOGLE_CLIENT_ID` và `email_verified === true`.
  - `server/index.mjs`: trả `demo: Boolean(...)` tại `/api/health`; cô lập `/api/cloud/overview`, `shares` (chỉ trả chủ tệp) và toàn bộ route `/api/cloud/files/:id*` theo `org_id` (`404`) + quyền sửa/xóa/share (`403`); chặn tải link share khi tệp đã `trashed` (`404`) và rate-limit 5 lần sai mật khẩu / 15 phút / IP+token (`429`); đổi `DELETE /api/docs/:id` sang xóa mềm `deleted_at` + tự dọn sau 30 ngày + `POST /api/docs/:id/restore`; khóa `sheets` & `base` khỏi guest (`403`) và check `org_id`/`sheetAccessLevel`; lọc `/api/search` theo `canAccessChannel`, `docAccessLevel`, `sheetAccessLevel`; bổ sung `{ orgId }` / `docRow` cho toàn bộ lời gọi `broadcast(`.
  - `server/routes/knowledgePro.mjs`: cập nhật `docAccessLevel` (`deleted_at` -> `null`, `visibility === 'org'` đọc `doc.org_access` mặc định `'view'`); thêm `sheetAccessLevel` và `docBroadcastMeta` (chỉ trả metadata `id, org_id, title, emoji, author_id, visibility, org_access, updated_at, deleted_at`, không kèm `blocks`); cập nhật `PUT /docs/:id/permissions` nhận `org_access`; truyền `{ orgId, docRow }` vào các `broadcast('.
  - `server/ws.mjs`: thêm `sheetAccessLevel` vào `wsDeps`; kiểm tra `deleted_at`, tồn tại thực của `doc`/`sheet`/`base` và ACL trong `authorizeCollabJoin` (không có quyền -> `collab:denied`); thêm `{ orgId }` cho `typing:*`; áp dụng `docAccessLevel` cho mọi `broadcast('doc:*')`.
  - `server/routes/platformEnterprise.mjs`: khóa `/api/search/unified` qua `canAccessChannel` và `docAccessLevel` + `deleted_at IS NULL`.
  - `server/bot.mjs`, `server/mailGateway.mjs`, `server/routes/attendanceGroups.mjs`, `server/routes/commsPro.mjs`, `server/routes/enterprise.mjs`, `server/routes/larkDesktop.mjs`, `server/routes/larkPower.mjs`, `server/routes/meetings.mjs`, `server/routes/mesh.mjs`, `server/routes/orgs.mjs`, `server/routes/platformOps.mjs`, `server/routes/pulse.mjs`, `server/routes/workflows.mjs`, `server/routes/workPro.mjs`: bổ sung `{ orgId }` (và `docBroadcastMeta` + `docRow` ở `meetings.mjs`, `pulse.mjs`) cho toàn bộ lời gọi `broadcast(`.
- **Client**:
  - `client/src/api.ts`: thêm `demo?: boolean` trong `probeServerHealth()` và thêm `api.getDocs()`.
  - `client/src/components/LoginView.tsx`: xóa `u-minhanh` khỏi `DEMO_ACCOUNTS`, chỉ hiện nút demo khi `/api/health` trả `demo: true` (và `!clean_mode`).
  - `client/src/store/useWorkspace.ts`: thay chèn/cập nhật thô `doc:created`/`doc:updated` bằng gọi `api.getDocs()` theo ACL; thêm listener phát custom event cho `moments:updated` và `lingo:updated`.
  - `client/src/views/MomentsView.tsx` & `client/src/views/LingoView.tsx`: thêm listener `ekoflow:moments-updated` / `ekoflow:lingo-updated` để tự reload danh sách.
- **Test mới & test cập nhật**:
  - Tạo mới `server/test-r21-auth-tenant.mjs`.
  - Cập nhật 6 test cũ bị ảnh hưởng do đổi hành vi bảo mật có chủ đích của R21: `server/test-r6-multitenant-storage-mesh.mjs`, `server/test-r7-platform-ops-lark-desktop.mjs`, `server/test-r8-standalone-ops-lark-suite.mjs`, `server/test-enterprise-mesh.mjs` (chuyển helper đăng nhập từ `/api/auth/google` không `id_token` sang `/api/auth/register` vì R21 khóa sandbox Google trả `400`); `server/test-r13-lark-engine.mjs` (tạo doc thật `visibility: 'org', org_access: 'edit'` thay cho ID giả `'doc-r13-collab-sync'` và kiểm tra Org 2 nhận `collab:denied` theo R21); `server/test.mjs` (bổ sung login JWT, temp DB cô lập và kiểm tra xóa mềm `deleted_at`).

### Danh sách lời gọi `broadcast(` đã sửa (bổ sung `options.orgId` / `docRow`)
- `server/routes/larkPower.mjs`: 5 chỗ `moments:updated`, 3 chỗ `lingo:updated` (`{ org_id: orgId }, null, { orgId }`), 2 chỗ `message:updated` (ding), 1 chỗ `channel:updated`, 2 chỗ `channel:created` + `message:created` (`approval`), 1 chỗ `channel:created` (`calendar`).
- `server/index.mjs`: toàn bộ lời gọi chưa scope trước đây gồm `cloud:updated` / `file:created`, `user:updated`, `message:created`/`updated`/`deleted`, `channel:created`/`updated`/`reads_updated`, `project:created`, `task:created`/`updated`/`deleted`/`comment_created`, `doc:created`/`updated`/`deleted` (kèm `docBroadcastMeta` + `docRow`), `sheet:created`/`updated`/`deleted`, `base:updated`, `approval:created`/`updated`, `checkin:updated`, `standup:created`, `kudos:created`, `deal:created`/`updated`, `okr:updated`, `skill:updated`, `mail:created`/`updated`/`deleted`, `calendar:updated`, `dispatchScheduledRow`.
- `server/bot.mjs`: `task:created`, `message:created` (scope theo `channels.org_id`).
- `server/mailGateway.mjs`: 3 chỗ `mail:updated` (outbox), 2 chỗ `mail:created`, 1 chỗ `mail:updated` (send/relay).
- `server/ws.mjs`: `typing:*` (`{ orgId: socket.user?.active_org_id || 'org-ekotech' }`) và lọc `doc:*` trong `broadcast()` qua `docAccessLevel`.
- `server/routes/attendanceGroups.mjs`: 2 chỗ `attendance:group_updated`, 1 chỗ `attendance:group_deleted`.
- `server/routes/commsPro.mjs`: `channel:updated`, 2 chỗ `topic:updated`, `calendar:rsvp`, `calendar:updated`.
- `server/routes/enterprise.mjs`: `user:updated`.
- `server/routes/knowledgePro.mjs`: 2 chỗ `doc:access-updated`, 2 chỗ `doc:comment` (kèm `{ orgId, docRow }`).
- `server/routes/larkDesktop.mjs`: `mail:created`, 2 chỗ `channel:tabs_updated`, `user:updated`.
- `server/routes/meetings.mjs`: `call:incoming` (create & invite), `call:declined`, `call:dismissed`, `doc:created`/`updated` (kèm `docBroadcastMeta` + `docRow`).
- `server/routes/mesh.mjs`: 8 chỗ `mesh:updated` (topology/node/shard).
- `server/routes/orgs.mjs`: `org:updated`.
- `server/routes/platformOps.mjs`: 3 chỗ `mesh:updated`.
- `server/routes/pulse.mjs`: `doc:created` (`docBroadcastMeta` + `docRow`), `base:updated` (`{ orgId }`).
- `server/routes/workflows.mjs`: `message:updated` (`syncChatCard`), `leave:updated`, 2 chỗ `checkin:updated`, 4 chỗ `approval:updated`.
- `server/routes/workPro.mjs`: 3 chỗ `sprint:updated`, 2 chỗ `task:updated`, 2 chỗ `task:dependencies`, 3 chỗ `okr:updated`.

### Kết quả kiểm thử & Build
- `node server/test-r21-auth-tenant.mjs`: **8/8 PASS** (`exit 0`).
- `node server/test.mjs` + toàn bộ `server/test-r1`..`test-r21`: **22/22 PASS, 0 FAIL**.
- Các bộ test phụ (`test-*.mjs` còn lại): **21/23 PASS** (`test-enterprise-mesh.mjs` PASS sau khi cập nhật helper đăng ký).
- Build: `npm run build` (`tsc -b && vite build`) **PASS (0 lỗi TS)**; `npm run build:ops` **PASS**.

### Ngoài phạm vi (ghi nhận, không sửa lấn)
- `server/test-base-v2.mjs` và `server/test-p0-vault-encryption.mjs` fail do lệch giả lập test cũ từ các round trước (không phát sinh từ R21: `test-base-v2` kỳ vọng tên record xuất hiện trong template tĩnh không dùng `{{...}}`; `test-p0` đọc key `gemini_api_key` chưa có prefix `org-ekotech:`).
- Các hạng mục R22 (nếu có) không đụng chạm trong round này.

