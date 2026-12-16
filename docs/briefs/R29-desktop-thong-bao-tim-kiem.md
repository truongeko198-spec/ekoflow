# R29 — Desktop, thông báo, tìm kiếm toàn cục, Drive & Base

Vai trò: đội code. Làm sau R28. Đây là round cuối trước khi build bản phát hành 3.1.0.

## Desktop (desktop/main.cjs)
1. Đóng cửa sổ thì thu xuống khay, không thoát app (`window-all-closed` ~632 đang quit trên Windows). Menu khay có: Mở / Tắt thông báo 1 giờ / Thoát.
2. Thông báo OS gốc qua IPC `desktop:show-notification`. notificationEngine.ts (~132-149) dùng IPC khi chạy trong Electron, Notification API khi chạy web. Mọi thông báo mới (tin nhắn, @mention, phê duyệt, nhắc việc, nhắc lịch) đều đi qua engine này, tôn trọng chế độ "Không làm phiền".
3. Tự khởi động cùng Windows (`setLoginItemSettings`, có bật/tắt trong cài đặt). Deep link `ekoflow://` (`setAsDefaultProtocolClient`). `second-instance` chuyển argv deep link vào app.
4. Bảo mật:
   - `setWindowOpenHandler` (~582) chỉ mở ngoài với `https:`/`mailto:`;
   - thêm guard `will-navigate`;
   - `sandbox: true`, `contextIsolation: true`.
5. Badge số chưa đọc trên taskbar (`setOverlayIcon`) và nháy taskbar khi có @mention.

## Thông báo
1. Bấm thông báo phải mở đúng đối tượng (App.tsx ~79-93, AppShell ~1096): doc (cuộn tới bình luận), task (mở panel chi tiết), base record, đơn phê duyệt, sự kiện lịch, tin nhắn (nhảy tới tin). Server đã gửi `target_id`; bổ sung `target_type` nếu thiếu.
2. Trung tâm thông báo:
   - phân trang;
   - lọc theo module, theo chưa đọc, theo @mình;
   - đánh dấu đã đọc/chưa đọc, đọc tất cả, hoãn 1 giờ hoặc đến mai.

## Tìm kiếm toàn cục (Ctrl+K)
- Mở rộng `/api/search` thêm: sự kiện lịch, đơn phê duyệt, OKR, Moments, Lingo, danh bạ, base record.
- Dùng FTS5, xếp hạng theo độ khớp và độ mới.
- Bộ lọc theo loại. Kết quả có highlight, Enter mở đúng đối tượng.
- Lưu lịch sử tìm gần đây.

## Drive (Cloud)
- Thư mục lồng nhau: tạo, đổi tên, di chuyển, xoá (bỏ `parent_id: 'fld-root'` cứng ở CloudView.tsx ~186). Có breadcrumb, kéo thả file vào thư mục.
- Chia sẻ cho người/phòng ban với quyền xem/sửa, ngoài link share.
- Xem trước PDF (pdf.js), ảnh, video, text. Office thì hiện thẻ thông tin + tải xuống.
- Thùng rác tự xoá sau 30 ngày, có "Khôi phục tất cả".

## Base
1. Automation "nhắc khi trường đổi" không chạy: client gửi `trigger.type` (BaseView.tsx ~499-506), server so `trigger.event` (index.mjs ~3846). Thống nhất schema, có migration cho automation đã tạo.
2. `handleFormSubmit` (~559) và `handleResizeField` (~536): thêm try/catch, gửi `expected_version`.
3. View mới: Lịch, Gantt/Timeline (type đã có trong test e2e, client chưa render).
4. Trường mới: Lookup, Rollup, Formula (dùng engine công thức của R27), Auto-number, Người tạo/Ngày tạo/Ngày sửa.
5. Lịch sử bản ghi, thùng rác bản ghi (xoá mềm). Form công khai có link chia sẻ, không cần đăng nhập, chống spam (giới hạn theo IP).

## Lỗi nhỏ còn lại
- Moments, Lingo (MomentsView ~242-337, LingoView ~201): thêm try/catch, toast, sửa bài, đính kèm ảnh.
- WorkplaceView ~63, 83: bỏ danh sách mặc định cứng khi đã có dữ liệu server; hiện lỗi thay vì nuốt.
- Trang chủ: widget "Việc của tôi hôm nay" và "Đơn chờ tôi duyệt", có nút duyệt nhanh (qua engine R24).

## Nghiệm thu
- `server/test-r29-desktop-search-drive-base.mjs` phải kiểm:
  - search trả sự kiện, đơn duyệt và base record, không trả thứ không có quyền;
  - thư mục lồng 3 cấp, di chuyển file;
  - chia sẻ cho user B quyền xem thì B đọc được nhưng không sửa được;
  - automation field_changed chạy;
  - lookup/rollup tính đúng;
  - form công khai tạo được record.
- Kiểm tay bản desktop: đóng cửa sổ vẫn nhận thông báo OS; bấm thông báo mở đúng tin; `ekoflow://` mở app.
- Chạy toàn bộ test, `npm run build` sạch.
- Nâng version lên 3.1.0 trong package.json, build lại `npm run desktop:build`. Ghi "Kết quả".

## Kết quả
### Phần A (Thông báo, Tìm kiếm toàn cục, Drive) — Hoàn thành
- **Phạm vi lượt này**: Chỉ triển khai `## Thông báo`, `## Tìm kiếm toàn cục (Ctrl+K)` và `## Drive (Cloud)`. Các phần `## Desktop`, `## Base`, `## Lỗi nhỏ còn lại` và nâng version `3.1.0` giữ nguyên cho Phần B/C.
- **Thay đổi chính**:
  - **Backend (`server/db.mjs`, `server/utils/cloudAcl.mjs`, `server/utils/searchEngine.mjs`, `server/routes/enterprise.mjs`, `server/routes/platformEnterprise.mjs`, `server/index.mjs`)**:
    - Thêm `notifications.target_type`, `notifications.snoozed_until`, phân trang `limit`/`offset`/`has_more`, lọc `module` (kèm alias `docs -> notes/doc`), `unread`, `mentions` (`@Tôi`), đánh dấu đã đọc/chưa đọc (`PATCH /api/notifications/:id/read`), hoãn thông báo & tự thức dậy khi đến hạn (`PATCH /api/notifications/:id/snooze`).
    - Mở rộng `runUnifiedGlobalSearch` + bảng `fts_global_extra` (hỗ trợ chuẩn hóa `đ/Đ` tiếng Việt) cho `/api/search` & `/api/search/unified` phủ thêm Lịch (`event`), Đơn duyệt (`approval`), OKR (`okr`), Moments (`moment`), Lingo (`lingo`), Danh bạ (`person`) và bản ghi Base (`base_record`), xếp hạng theo khớp từ khóa + độ mới, cô lập chặt chẽ theo `org_id` và ACL từng tài nguyên.
    - EkoDrive: thêm `cloud_permissions` (quyền `view`/`edit` theo user & phòng ban, phạm vi `workspace`/`restricted`/`private`), API thư mục lồng nhiều cấp + chống vòng lặp `parent_id`, xóa thư mục tự đưa tệp bên trong vào Thùng rác, `POST /api/cloud/trash/restore-all`, cột `trashed_at` + tự dọn vĩnh viễn sau 30 ngày (`purgeExpiredCloudTrash`), giữ file Drive cũ mở & tải bình thường.
  - **Frontend (`client/src/types.ts`, `api.ts`, `store/useWorkspace.ts`, `App.tsx`, `AppShell.tsx`, `CommandPalette.tsx`, `CloudView.tsx`, `ShareModal.tsx`, `MediaLightbox.tsx`, `ApprovalsView.tsx`, `CalendarView.tsx`, `MailView.tsx`)**:
    - Click thông báo mở đúng đối tượng (`message` cuộn tới tin, `task`, `doc#block`, `approval`, `event`, `email`, `file`); Notification Center có lọc, đánh dấu chưa đọc/đã đọc, hoãn 1 giờ / sáng mai 08:00 giờ VN, tải thêm.
    - Ctrl+K thêm tab Lịch/Phê duyệt/OKR/Moments/Lingo, highlight từ khóa khớp, lưu lịch sử tìm kiếm gần đây trong `localStorage`, Enter mở đúng đích.
    - Drive có cây thư mục lồng, breadcrumb, đổi tên/di chuyển/xóa thư mục, kéo-thả tệp vào thư mục, modal chia sẻ User/Phòng ban + Share Link, khôi phục tất cả từ thùng rác + thông báo 30 ngày, xem PDF qua `pdfjs-dist` canvas & thẻ tải tệp Office, khóa UI chỉnh sửa khi chỉ có quyền `view`.
- **Kiểm tra & Build**:
  - `Set-Location d:\ekoflow\client; npx.cmd tsc --noEmit` -> Pass (exit 0).
  - `node server/test-r29-desktop-notify-search.mjs` -> Pass **6/6** (`N1`, `S1`, `S2`, `D1`, `D2`, `D3`, gồm kiểm migration file Drive cũ).
  - Toàn bộ test server (`server/test.mjs` + toàn bộ `server/test-*.mjs`): **53/53 file test pass, 0 failed**.
  - `npm.cmd run build` & `npm.cmd run build:ops` -> Cả 2 Pass (exit 0, đã đóng gói `pdf.worker.min`).

### Phần B (Base & Lỗi nhỏ còn lại) — Hoàn thành
- **Server (`server/`)**:
  - `db.mjs`: thêm cột `base_records.auto_number`, `updated_by`, `deleted_at`, `deleted_by`; tạo bảng `base_record_history`, `base_public_forms`; backfill `auto_number` và migrate trigger/action cũ (`trigger.type` -> `trigger.event`, `action.type: 'send_chat'` -> `'chat_message'`) giữ nguyên toàn bộ dữ liệu Base cũ; loại bản ghi xoá mềm khỏi `record_count`, FTS5 rebuild và FTS5 triggers.
  - `utils/baseCompute.mjs`: nâng cấp engine tính `lookup`, `rollup`, `formula` (`IF`, `AND`, `OR`, `NOT`, `SUM`, `AVG`/`AVERAGE`, `MIN`, `MAX`, `ROUND`, `ABS`, `CONCAT`, `UPPER`, `LOWER`, `LEN`, `LEFT`, `RIGHT`, `DAYS_UNTIL` theo ngày VN, `#DIV/0!`/`#VALUE!`), `auto_number` và trường hệ thống (`created_by`, `updated_by`, `created_at`, `updated_at`).
  - `utils/baseAutomationEngine.mjs` & `routes/enterprise.mjs`: chuẩn hoá trigger/action, biến `{{record_title}}`, chỉ bắn `field_changed` khi trường theo dõi thực sự thay đổi khi cập nhật, bỏ qua bản ghi đã xoá mềm trong nhắc lịch.
  - `index.mjs` & `routes/basePro.mjs`: `GET/PATCH/DELETE` bản ghi có `expected_version` (409), ghi `base_record_history`, xoá mềm vào thùng rác/khôi phục/xoá vĩnh viễn (`?permanent=1`), API public form không cần đăng nhập kèm honeypot (400) & rate limit IP (`429`), và `searchEngine.mjs` loại bản ghi xoá mềm khỏi tìm kiếm Ctrl+K.
  - `routes/larkPower.mjs`: bổ sung `PATCH /moments/:id` (tác giả hoặc admin sửa nội dung, danh mục, ảnh đính kèm).
- **Client (`client/src/`)**:
  - Base: bổ sung `client/src/views/base/baseFormulaEval.ts`, `BaseCalendarView.tsx`, `BaseGanttView.tsx`, `FieldConfigPopover.tsx`, `BaseGridTable.tsx` (bỏ duplicate switch cases, chỉ đọc cho trường tự tính/hệ thống), `BaseView.tsx` (lịch sử bản ghi, thùng rác/khôi phục, link biểu mẫu công khai, sửa `handleQuickRemindFieldChange` & `expected_version`), `components/PublicBaseFormPage.tsx` và route `?public_form=<token>` trong `App.tsx`.
  - Lỗi nhỏ còn lại: `MomentsView.tsx` (sửa bài + đính kèm ảnh + thông báo lỗi), `LingoView.tsx` (sửa thuật ngữ + thông báo lỗi), `WorkplaceView.tsx` (bỏ danh sách ưa thích hardcode, hiển thị banner lỗi + nút "Thử lại"), `HomeView.tsx` ("Đơn chờ tôi duyệt" lọc theo quyền duyệt qua engine R24 + "Việc của tôi hôm nay" theo ngày VN), `ApprovalsView.tsx` (sửa `.catch(() => {})` ở `loadWorkflows` và `loadDelegations` -> toast lỗi tiếng Việt), và rà soát sạch toàn bộ `client/src` (còn 0 `.catch(() => {})` rỗng).
- **Kiểm thử & Build**:
  - `client`: `npx.cmd tsc --noEmit` -> Pass (0 lỗi); grep `\.catch\(\(\)\s*=>\s*\{\s*\}\)` -> `0` kết quả.
  - `node server/test-r29-desktop-notify-search.mjs`: **11/11 pass** (`N1`, `S1`, `S2`, `D1`-`D3`, `B1`-`B5`).
  - Cô lập `server/test-phase3.mjs` sang DB tạm `EKOFLOW_DB_PATH` để không cạn phép năm của `u-ducminh` trên DB dev; `node server/test-phase3.mjs` -> Pass.
  - Toàn bộ test server (`server/test.mjs` + toàn bộ `server/test-*.mjs`): **53/53 file test pass, 0 failed**.
  - `npm.cmd run build` & `npm.cmd run build:ops` -> Cả 2 Pass (exit 0).

### Phần C (Desktop 3.1.0 & Đóng gói phát hành) — Hoàn thành
- **Desktop (`desktop/desktopHelpers.cjs`, `desktop/main.cjs`, `desktop/preload.cjs`, `desktop/ops-main.cjs`)**:
  - Đóng cửa sổ thu gọn xuống khay hệ thống (`close` -> `hide()` khi có Tray, `window-all-closed` không thoát app trên Windows trừ khi chọn **Thoát EkoFlow**); menu khay gồm **Mở EkoFlow**, **Tắt thông báo 1 giờ** (toggle có đồng hồ hẹn bật lại + đồng bộ `desktop:mute-changed`), **Chấm công**, **Cuộc họp Video**, **Thoát EkoFlow**.
  - Thông báo OS gốc qua IPC `desktop:show-notification`: `client/src/utils/notificationEngine.ts` dùng IPC khi chạy trong Electron (tôn trọng cả DND trên web và chế độ "Tắt thông báo 1 giờ" ở khay) và Web Notification API khi chạy trình duyệt; click thông báo focus app và gửi đầy đủ `target_type`/`target_id`/`channel_id`/`meta` tới `App.tsx` mở đúng đối tượng.
  - Tự khởi động cùng Windows (`app.setLoginItemSettings`) kèm tuỳ chọn bật/tắt **Khởi động EkoFlow cùng Windows** trong Cài đặt Desktop ([ProfilePopover.tsx](file:///d:/ekoflow/client/src/components/ProfilePopover.tsx)); deep link `ekoflow://` (`setAsDefaultProtocolClient('ekoflow')`, `second-instance`, `open-url`, cold-start `consumePendingDeepLink`).
  - Bảo mật Electron: bật `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`; `setWindowOpenHandler` chỉ mở ngoài đối với `https:`/`mailto:`; thêm guard `will-navigate` chặn mọi điều hướng ngoài `http://127.0.0.1:<port>`/`localhost:<port>` trên cả `main.cjs` và `ops-main.cjs`.
  - Taskbar badge số chưa đọc (`setOverlayIcon` 16x16 BGRA trên Windows) đồng bộ theo tin chưa đọc + thông báo ngoài chat trong `App.tsx`, và nháy taskbar (`flashFrame(true)`) khi có `@mention` hoặc tin khẩn (`useWorkspace.ts` / `main.cjs`).
- **Nâng version `3.1.0`**: cập nhật `package.json`, `client/package.json`, `server/package.json`, `server/index.mjs` (`/api/health` & `/api/health` trên Ops), `server/test-r12-production-readiness.mjs`, và khai báo `protocols: [{ schemes: ["ekoflow"] }]` trong `package.json`.
- **Kiểm thử, Build & Kiểm bản cài 3.1.0**:
  - `client`: `npx.cmd tsc --noEmit` -> Pass (0 lỗi); grep `\.catch\(\(\)\s*=>\s*\{\s*\}\)` -> `0` kết quả.
  - `node server/test-r29-desktop-notify-search.mjs`: **14/14 pass** (`N1`, `S1`, `S2`, `D1`-`D3`, `B1`-`B5`, `C1`-`C3`).
  - Toàn bộ test server (`server/test.mjs` + toàn bộ `server/test-*.mjs`): **53/53 file test pass, 0 failed**.
  - `npm.cmd run build`, `npm.cmd run build:ops`, `npm.cmd run desktop:build`: tất cả Pass (exit 0).
  - Xác minh gói `win-unpacked\resources`: đủ `server/node_modules/docx@9.16.2`, `mammoth@1.13.0`, `yjs@13.6.33`, và `client-dist/assets/pdf.worker.min-CIqJB0yW.mjs` (`1,271,915` bytes).
  - Chạy thử bản đóng gói `d:\ekoflow\release\win-unpacked\EkoFlow.exe` (`EKOFLOW_PORT=3895`, `--user-data-dir` tạm): `GET /api/health` trả `200 OK` (`"version":"3.1.0"`, `"db":"ok"`), `GET /` trả `200 OK`.
  - File cài đặt `3.1.0` trong `d:\ekoflow\release` (giữ nguyên các file `3.0.0` cũ):
    - `d:\ekoflow\release\EkoFlow Setup 3.1.0.exe` — **134,574,963 bytes (~128.34 MB)**
    - `d:\ekoflow\release\EkoFlow 3.1.0.exe` (portable) — **116,424,420 bytes (~111.03 MB)**

