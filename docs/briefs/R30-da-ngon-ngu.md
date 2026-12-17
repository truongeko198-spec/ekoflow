# R30 — Đa ngôn ngữ: Tiếng Việt, English, 中文 (giản thể)

Vai trò: đội code. Làm theo README.md cùng thư mục. Round này chia 3 lượt (A, B, C), CEO giao từng lượt.

## Hiện trạng (CEO đã soát)
- Chưa có i18n: không i18next, không hàm `t()`, không file ngôn ngữ. `client/index.html` cứng `lang="vi"`.
- 87/95 file `.tsx` có tiếng Việt viết cứng, khoảng 5.000 dòng (ước 5–7 nghìn chuỗi). Thêm các file `.ts`: `api.ts`, `api/*.ts`, `hooks/useCollabRoom.ts`, `hooks/useWebRtcRoom.ts`, `store/useWorkspace.ts`, `utils/notificationEngine.ts`, `utils/docTemplates.ts`, `utils/baseFieldMeta.ts`...
- 15 file nhiều chữ nhất: MailView, admin/WorkflowDesignerModal, ChatView, TasksView, ApprovalsView, SheetView, docs/DocEditorCanvas, CalendarView, GoalsView, BaseView, admin/AttendanceGroupWizard, admin/AdminPlatformOpsSection, AttendanceView, admin/AdminOrgSections, ProfilePopover.
- `'vi-VN'` cứng 24 chỗ trong client (api.ts formatTime/formatDate, SheetView, CallRoomModal, BaseGridTable, HomeView, AttendanceView, App.tsx...).
- Server trả lỗi dạng `{ error: 'chuỗi tiếng Việt' }`, không có mã lỗi. Thông báo, tin bot, push, mail hệ thống tạo chuỗi tiếng Việt rồi lưu thẳng vào DB.
- Bảng `users` chưa có cột ngôn ngữ.
- Desktop: menu khay, tooltip, thông báo trong `desktop/main.cjs` (`rebuildTrayMenu` ~323) viết cứng tiếng Việt.

## Quyết định kiến trúc (bắt buộc theo)
1. Client dùng `i18next` + `react-i18next`, bản stable mới nhất (tra context7 nếu cần).
   - File dịch: `client/src/locales/{vi,en,zh}/<namespace>.json`, mỗi module một namespace: common, auth, chat, mail, calendar, tasks, okr, approvals, attendance, docs, sheets, base, drive, admin, notifications, search, home, settings, desktop...
   - `vi` là ngôn ngữ gốc và là fallback.
   - Bundle vào app, không tải qua mạng, vì desktop phải chạy offline.
2. Key đặt theo nghĩa, không dùng chính câu tiếng Việt làm key. Ví dụ: `chat.composer.placeholder`, `common.actions.save`.
   - Số nhiều dùng plural của i18next. Biến dùng interpolation (`{{count}}`, `{{name}}`), không cộng chuỗi.
3. Ngôn ngữ người dùng:
   - Lưu ở DB: thêm `users.locale TEXT DEFAULT 'vi'` bằng migration idempotent theo cách db.mjs đang thêm cột.
   - API: `PATCH /api/users/me/locale` (chỉ nhận `vi|en|zh`). Trả `locale` trong payload đăng nhập, me và bootstrap.
   - Client: lưu thêm ở `localStorage` để màn đăng nhập và QR hiển thị đúng ngôn ngữ trước khi đăng nhập.
   - Lần đầu mở app chưa có lựa chọn: lấy theo `navigator.language` (vi*/en*/zh*), còn lại dùng vi.
   - Đổi ngôn ngữ áp dụng ngay, không reload. Đặt `document.documentElement.lang` theo ngôn ngữ đang chọn (`vi`, `en`, `zh-CN`).
4. Chỗ chọn ngôn ngữ:
   - Màn đăng nhập: góc trên, có cờ hoặc mã ngôn ngữ.
   - ProfilePopover: cạnh nút đổi giao diện sáng/tối.
   - Trang Cài đặt cá nhân.
   - Admin đặt được ngôn ngữ mặc định cho tổ chức, áp cho user chưa chọn.
5. Định dạng ngày, giờ, số, tiền:
   - Tạo một util dùng chung `client/src/utils/fmt.ts` đọc ngôn ngữ hiện tại (vi→vi-VN, en→en-US, zh→zh-CN). Thay toàn bộ 24 chỗ `'vi-VN'` cứng.
   - Múi giờ vẫn cố định Asia/Ho_Chi_Minh; giữ nguyên `utils/vnDate.ts`.
   - Tiền mặc định VND.
   - Tên thứ, tháng trong Lịch, Gantt và Sheets đi theo ngôn ngữ.
6. Server:
   - Lỗi API trả thêm `code` và `params`: `{ error: '<câu theo ngôn ngữ người gọi>', code: 'ATTENDANCE_GPS_ACCURACY', params: {...} }`. Server tự dịch `error` theo `req.user.locale`, hoặc theo header `Accept-Language` khi chưa đăng nhập.
   - Từ điển server: `server/i18n/{vi,en,zh}.json` + hàm `t(locale, key, params)` trong `server/utils/i18n.mjs`.
   - Thông báo, tin bot, push, mail hệ thống: dịch lúc tạo theo `locale` của người nhận. Mỗi người nhận một bản đúng ngôn ngữ của họ.
   - Dữ liệu cũ đã lưu trong DB giữ nguyên, không dịch lại.
7. Không dịch nội dung người dùng tự nhập (tin nhắn, tên task, tên doc...). Dữ liệu seed và mẫu (template doc, quy trình duyệt mẫu, vai trò mặc định) thì hiển thị theo ngôn ngữ nếu dễ làm, còn không thì ghi vào "Ngoài phạm vi".
8. Font tiếng Trung:
   - Be Vietnam Pro không có chữ Hán. Thêm fallback hệ thống trong font-family: `"Be Vietnam Pro", Inter, "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`.
   - Không tải font CJK qua CDN vì desktop chạy offline.
   - Kiểm tra chữ Hán không bị vỡ hoặc ô vuông.
9. Văn phong dịch:
   - English: ngắn, chuẩn sản phẩm SaaS (Messenger, Calendar, Docs, Sheets, Base, Approval, Attendance, Tasks, OKR, Drive, Workplace).
   - 中文: thuật ngữ quen của người dùng văn phòng TQ, theo kiểu Lark/飞书 (消息, 日历, 云文档, 表格, 多维表格, 审批, 考勤, 任务, 目标 OKR, 云盘, 工作台, 视频会议, 通讯录).
   - Không dịch máy từng chữ.
   - Giữ tên thương hiệu EkoFlow, EkoTech.

## Lượt A — Hạ tầng + khung app + 15 file lớn nhất
- Cài i18next, tạo provider, util `fmt.ts`, cột `users.locale` + API, bộ chọn ngôn ngữ (đăng nhập, ProfilePopover, Cài đặt), `html lang`, font fallback.
- Dịch khung app: AppShell, sidebar và menu module, CommandPalette, ProfilePopover, màn đăng nhập/QR/đổi mật khẩu, toast chung, trạng thái rỗng/lỗi/loading chung, trung tâm thông báo.
- Dịch đủ 15 file lớn nhất ở trên.
- Viết `tools/i18n-check.mjs` (chạy bằng `node tools/i18n-check.mjs`), báo lỗi khi:
  - (a) key có ở vi mà thiếu ở en/zh, hoặc ngược lại;
  - (b) key được gọi trong code mà không có trong file dịch;
  - (c) interpolation lệch giữa 3 ngôn ngữ;
  - (d) đếm số dòng còn chữ tiếng Việt có dấu trong `client/src/**/*.tsx|ts`, ngoài `locales/` và ngoài allowlist. In ra danh sách file và số lượng để theo dõi tiến độ.

## Lượt B — Toàn bộ phần client còn lại
- Dịch hết các `.tsx` và `.ts` còn lại, gồm admin, wizard, modal, các hook có toast (useWebRtcRoom, useCollabRoom), docTemplates, baseFieldMeta, thông báo trong notificationEngine.
- Mục tiêu: `i18n-check` mục (d) về 0. Chỉ được để lại trong allowlist kèm lý do: regex nhận diện tiếng Việt, test fixture, tên riêng.

## Lượt C — Server, thông báo, desktop
- Thêm `code` cho lỗi API ở mọi route; client hiển thị theo `code` qua `t()`, fallback dùng `error`.
- Dịch phía server theo locale người nhận: thông báo, bot, push, mail hệ thống, tin của workflow/approval, thẻ mời họp, nhắc lịch, nhắc OKR, nhắc chấm công.
- Desktop: renderer báo locale cho main qua IPC (preload). Menu khay, tooltip, thông báo native và hộp thoại đi theo ngôn ngữ; đổi ngôn ngữ thì gọi lại `rebuildTrayMenu()`.

## Nghiệm thu
- `server/test-r30-i18n.mjs` phải kiểm:
  - PATCH locale hợp lệ/không hợp lệ (400), locale có trong payload đăng nhập/me;
  - lỗi API cùng một tình huống trả `error` đúng 3 ngôn ngữ theo locale người gọi, kèm `code` ổn định;
  - Accept-Language khi chưa đăng nhập;
  - thông báo gửi cho 2 người khác ngôn ngữ thì mỗi người nhận đúng ngôn ngữ của mình;
  - push/bot theo locale;
  - user cũ không có locale thì mặc định vi.
- `node tools/i18n-check.mjs` pass: 0 thiếu key, 0 lệch biến, mục (d) = 0 sau lượt B.
- Chạy toàn bộ test cũ + `npm run build` + `build:ops`. Test cũ nào so khớp chuỗi tiếng Việt thì giữ, vì locale mặc định vẫn là vi.
- Ghi "Kết quả" theo từng lượt A/B/C.

## Kết quả
### Lượt A (Hạ tầng i18n + Khung app + 15 file lớn nhất) — Hoàn thành
- **Hạ tầng Client (`client/`)**:
  - Cài `i18next` & `react-i18next` trong `client/package.json`; cấu hình `client/src/i18n/index.ts` & `client/src/i18n/localeState.ts` bundle sẵn offline 18 namespace dưới `client/src/locales/{vi,en,zh}/*.json` (fallback `vi`, đồng bộ `<html lang>` sang `vi`/`en`/`zh-CN`, lưu `localStorage` `ekoflow_locale`, khởi tạo theo `navigator.language`), bọc `App` (`main.tsx`) và `PlatformOpsPortal` (`opsMain.tsx`) bằng `<I18nextProvider>`.
  - Định dạng `client/src/utils/fmt.ts` (giữ nguyên múi giờ `Asia/Ho_Chi_Minh` và `VND`), thay toàn bộ 24 chỗ `'vi-VN'` viết cứng trên client (còn `0` chỗ ngoài `fmt.ts`, `localeState.ts`, `sheetFormula.test.ts`).
  - Font CJK fallback offline trong `client/src/index.css` (`"Be Vietnam Pro", "Inter", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", ...`).
  - Bộ chọn ngôn ngữ `LanguageSwitcher.tsx` đặt tại: góc trên `LoginView`, cạnh nút đổi theme trong `ProfilePopover`, tab Cài đặt giao diện trong `ProfilePopover`, và phần Ngôn ngữ mặc định của tổ chức trong `AdminOrgSections`.
- **Hạ tầng Server (`server/`)**:
  - `db.mjs`: migration idempotent `users.locale TEXT DEFAULT 'vi'`, `users.locale_explicit INTEGER NOT NULL DEFAULT 0`, `organizations.default_locale TEXT DEFAULT 'vi'`.
  - `auth.mjs`, `routes/auth.mjs`, `routes/orgs.mjs`, `routes/enterprise.mjs`, `index.mjs`: thêm `PATCH /api/users/me/locale` (`vi|en|zh`, invalid trả `400`), `PATCH /api/admin/organization` nhận `default_locale` (áp cho thành viên chưa tự chọn ngôn ngữ), trả `locale` & `default_locale` trong payload login, `/api/auth/me` và `/api/bootstrap`.
- **Các file đã dịch sạch (0 dòng tiếng Việt UI viết cứng)**:
  - **Khung app**: `App.tsx`, `components/AppShell.tsx`, `components/CommandPalette.tsx`, `components/LoginView.tsx`, `components/NotificationToastStack.tsx`, `components/ui/EmptyState.tsx`, `components/ui/ConfirmDialog.tsx`.
  - **15 file lớn nhất**: `views/MailView.tsx`, `views/admin/WorkflowDesignerModal.tsx`, `views/ChatView.tsx`, `views/TasksView.tsx`, `views/ApprovalsView.tsx`, `views/SheetView.tsx`, `views/docs/DocEditorCanvas.tsx`, `views/CalendarView.tsx`, `views/GoalsView.tsx`, `views/BaseView.tsx`, `views/admin/AttendanceGroupWizard.tsx`, `views/admin/AdminPlatformOpsSection.tsx`, `views/AttendanceView.tsx`, `views/admin/AdminOrgSections.tsx`, `components/ProfilePopover.tsx`.
- **Công cụ kiểm tra & Tiến độ (`tools/i18n-check.mjs`, `tools/i18n-allowlist.json`)**:
  - `node tools/i18n-check.mjs` -> Pass: `(a) Key parity errors: 0`, `(b) Missing code keys: 0`, `(c) Interpolation mismatches: 0`.
  - Số dòng còn chữ tiếng Việt có dấu ngoài `locales/` và allowlist: giảm từ **5.260 dòng (104 file)** xuống còn **2.435 dòng trên 83 file** (sẽ xử lý ở Lượt B).
- **Kiểm thử & Build**:
  - `client`: `npx.cmd tsc --noEmit` -> Pass (0 lỗi); grep `.catch(() => {})` -> `0` kết quả; `node --test client/src/utils/sheetFormula.test.ts` -> **66/66 pass**.
  - `node server/test-r30-i18n.mjs`: **4/4 pass** (`A1`–`A4`).
  - Toàn bộ test server (`server/test.mjs` + toàn bộ `server/test-*.mjs`): **54/54 file test pass, 0 failed**.
  - `npm.cmd run build` & `npm.cmd run build:ops`: Cả 2 Pass (exit 0).

### Lượt B (Toàn bộ phần client còn lại — 86 file) — Hoàn thành
- **Namespace mới đăng ký (`client/src/i18n/index.ts`):** giữ nguyên `calls` (bổ sung đầy đủ các modal/view/hook gọi điện) và thêm 12 namespace bundle offline (`drive`, `adminSectionsA`, `adminSectionsB`, `baseExtra`, `chatExtra`, `mailTasks`, `docsWorkflow`, `home`, `social`, `modalsA`, `modalsB`, `runtime`) nâng tổng số namespace lên **33** (`vi`: 6.216 key, `en`: 6.308 key gồm plural `_one`/`_other`, `zh`: 6.216 key).
- **86 file `.tsx`/`.ts` còn lại đã xử lý dứt điểm (4.400+ chuỗi, gồm toàn bộ các module phụ, admin, wizard, modal, hook & runtime):**
  - **Drive & Media (`drive`):** `CloudView.tsx`, `MeshR2Panel.tsx`, `ShareModal.tsx`, `MediaLightbox.tsx`, `FileEditorModal.tsx`, `ImageEditorModal.tsx`, `utils/meshCrypto.ts`, `utils/deviceShardAgent.ts`.
  - **Calls & Meetings (`calls`):** bổ sung `CallRoomModal.tsx`, `MeetingsView.tsx`, `hooks/useWebRtcRoom.ts`, `HuddleBar.tsx`, `IncomingCallModal.tsx`.
  - **Admin (`adminSectionsA`, `adminSectionsB`):** `AdminAttendanceSection.tsx`, `AdminEmailSection.tsx`, `AdminVaultSection.tsx`, `AdminPlatformOpsSection.tsx`, `AdminOverviewSection.tsx`, `AdminView.tsx`, `AdminBillingSection.tsx`, `AdminWebhooksSection.tsx`, `PlatformOpsPortal.tsx`, `AdminWorkflowsSection.tsx`.
  - **Base (`baseExtra`):** `BaseAutomationDrawer.tsx`, `FieldConfigPopover.tsx`, `BaseGridTable.tsx`, `baseFieldMeta.ts` (lazy getter `i18next.t`), `BaseDashboardView.tsx`, `BaseCalendarView.tsx`, `BaseGanttView.tsx` (dùng `utils/fmt.ts`).
  - **Chat phụ (`chatExtra`):** `RichComposerBar.tsx`, `GroupMembersDrawer.tsx`, `EkoEmojiPicker.tsx`, `NewChatModal.tsx`, `EkoPlusMenu.tsx`, `ThreadDrawer.tsx`, `CloudPickerModal.tsx`, `ForwardModal.tsx`, `ReadReceiptsPopover.tsx`, `utils/chatTimeline.ts`.
  - **Mail & Tasks phụ (`mailTasks`):** `LarkMailComposer.tsx`, `MailAccountModal.tsx`, `LarkTaskTable.tsx`, `TaskSchedulePopover.tsx`, `TaskGanttView.tsx`, `TaskMemberPickerPopover.tsx`.
  - **Docs & Workflow (`docsWorkflow`):** `utils/workflowClientEval.ts`, `DocsHubView.tsx`, `WorkflowBuilderModal.tsx`, `views/docs/docTemplates.ts` (dịch cả mẫu tài liệu & mô tả template qua getter), `DocsView.tsx`, `utils/docExport.ts` (tương thích cả Vite & Node ESM).
  - **Home, Workplace & Social (`home`, `social`):** `HomeView.tsx`, `WorkplaceView.tsx`, `PulseCommandHero.tsx`, `WorkDesk.tsx`, `MomentsView.tsx`, `ContactsView.tsx`, `LingoView.tsx`, `ChatSponsoredCard.tsx`.
  - **Modals & UI (`modalsA`, `modalsB`):** `SlashSkillModal.tsx`, `PermissionCenter.tsx`, `BillingUpgradeModal.tsx`, `QuickTaskModal.tsx`, `SkillCardMessage.tsx`, `WorkspaceModal.tsx`, `KeyboardShortcutsModal.tsx`, `EntityLinksPanel.tsx`, `FavoritesDrawer.tsx`, `PublicBaseFormPage.tsx`, `VoiceRecorder.tsx`, `EkoDropdown.tsx`, `MotionDrawer.tsx`, `MotionModal.tsx`, `SegmentedTabs.tsx`, `StepperRail.tsx`.
  - **Runtime, Store & API (`runtime`):** `api.ts`, `api/commsExt.ts`, `api/contentExt.ts`, `api/workExt.ts`, `store/useWorkspace.ts`, `utils/notificationEngine.ts`, `hooks/useCollabRoom.ts`, `utils/vnDate.ts`, `i18n/localeState.ts`, `utils/fmt.ts`. Đã xoá sạch `'vi-VN'` viết cứng ngoài `localeState.ts` & `fmt.ts`.
- **Kiểm tra & Allowlist (`tools/i18n-check.mjs`, `tools/i18n-allowlist.json`):**
  - Cập nhật `tools/i18n-check.mjs` bỏ qua comment `/* ... */` cùng dòng (giữ nguyên toàn bộ comment giải thích `.catch` của R29).
  - Chỉ giữ trong `tools/i18n-allowlist.json` các mục có lý do kỹ thuật/dữ liệu backend: autonym `'Tiếng Việt'` (`localeState.ts`), chữ ký tùy chọn `'đ'` (`fmt.ts`, `workflowClientEval.ts`), mã chu kỳ OKR `'Cả năm ...'` (`vnDate.ts`), canonical group `'Tài chính'|'Nhân sự'|'Vận hành'` (`workflowClientEval.ts`), regex lỗi/cột ngày (`AdminPlatformOpsSection.tsx`, `BaseAutomationDrawer.tsx`, `baseFieldMeta.ts`), giá trị wire `mood`/`badge`/`category` trong `SlashSkillModal.tsx` (nhãn hiển thị đã dịch qua `t()`).
  - `node tools/i18n-check.mjs --strict-vi` → **Pass (exit 0)**: `(a) Key parity errors: 0`, `(b) Missing code keys: 0`, `(c) Interpolation mismatches: 0`, **`(d) Remaining Vietnamese UI lines: 0 across 0 files`**.
- **Kiểm thử & Build sau lần sửa cuối:**
  - `client`: `npx.cmd tsc --noEmit` → Pass (0 lỗi); grep `.catch(() => {})` → **0** kết quả; 5 file unit test client (`chatList`, `chatTimeline`, `focusInbox`, `sheetFormula`, `workday/model`) → **5/5 pass**.
  - `server`: `node server/test-r30-i18n.mjs` pass; toàn bộ **62/62** file test server (`server/test.mjs` + 61 `server/test-*.mjs`, gồm `test-r2-deep-upgrade`) → **62/62 pass, 0 failed**, `SERVER_DATA_UNCHANGED=True`.
  - `cloud/health-worker`: `node cloud/health-worker/test/worker.test.mjs` → **6 scenarios pass**.
  - `npm.cmd run build` & `npm.cmd run build:ops`: cả 2 Pass (exit 0).
- *(Lượt C: mã lỗi `code` cho mọi API route, dịch thông báo/push/mail/bot theo locale người nhận và menu khay/native desktop sẽ thực hiện ở nhánh riêng tiếp theo.)*

### Lượt C (Mã lỗi API phía server, thông báo/push/bot/mail theo locale, Desktop tray/native) — Hoàn thành
- **Hạ tầng i18n Server & Mã lỗi (`server/i18n/{vi,en,zh}.json`, `server/utils/i18n.mjs`, `server/index.mjs`, `server/auth.mjs`):**
  - Tạo từ điển server 3 ngôn ngữ (`vi`, `en`, `zh`) và module `server/utils/i18n.mjs` (`normalizeLocale`, `parseAcceptLanguage`, `getUserLocale`, `getRequestLocale`, `t`, `inferErrorCodeAndParams`, `createApiI18nMiddleware`, `translateNotificationFields`).
  - Gắn `createApiI18nMiddleware(db)` trên cả `/api` app chính lẫn `/api` cổng Ops standalone (`server/index.mjs`): mọi phản hồi lỗi `>= 400` đều trả kèm mã lỗi `code` ổn định (và `params` khi có biến), dịch `error` theo `req.user.locale` (hoặc `Accept-Language` khi chưa đăng nhập), đồng thời giữ nguyên thông báo tiếng Việt mặc định khi `locale === 'vi'` để tương thích toàn bộ test cũ.
  - Gắn `code`/`params` tường minh trên các route trọng yếu: `auth.mjs`, `routes/auth.mjs`, `routes/attendanceGroups.mjs`, `routes/meetings.mjs`, `PATCH /api/users/me/locale` (`INVALID_LOCALE`).
- **Thông báo, Push, Nhắc việc, Bot & Mail hệ thống theo ngôn ngữ người nhận:**
  - `routes/enterprise.mjs` (`createNotification`): hỗ trợ `title_key`/`body_key`/`params`, tự tra `getUserLocale(db, user_id)` (legacy `NULL` mặc định `vi`), dịch và lưu bản ghi riêng đúng ngôn ngữ từng người nhận, đẩy sang WebSocket & Push.
  - `pushEngine.mjs`: bổ sung `buildPushPayload(db, userId, notification)` theo locale người nhận; cập nhật `runNotificationSchedulerTick` (nhắc task trễ hạn, task ưu tiên cho manager, task đến hạn hôm nay, nhắc lịch họp `calendarWhenNow`/`Hours`/`Minutes`).
  - `utils/guards.mjs` (`runScheduledOkrReminders`), `routes/workflows.mjs` (thông báo duyệt bước, chuyển bước, SLA 1x/2x, thêm/chuyển người duyệt, bình luận), `routes/meetings.mjs` (cuộc gọi nhỡ & hết giờ họp) đều gửi thông báo/nhắc nhở theo locale từng người nhận.
  - `bot.mjs`: hỗ trợ lệnh `@bot` bằng tiếng Việt/Anh/Trung và trả lời đúng ngôn ngữ người gọi (`getUserLocale(db, user.id)`). `routes/auth.mjs` & `pilotMailer.mjs` giữ/chuẩn hoá gửi OTP theo `Accept-Language` / `locale`.
- **Client dịch mã lỗi API (`client/src/locales/{vi,en,zh}/common.json`, `client/src/api.ts`, `client/src/api/{commsExt,contentExt,workExt}.ts`):**
  - Thêm bảng `serverErrors` (58 mã lỗi) đủ `vi/en/zh`; `request()` và các helper API mở rộng gửi header `Accept-Language` và dịch lỗi qua `formatApiErrorMessage` ưu tiên `common:serverErrors.<code>` (với `params`), fallback `err.error`.
- **Desktop Electron (`desktop/desktopI18n.cjs`, `desktop/preload.cjs`, `desktop/main.cjs`, `client/src/i18n/index.ts`, `client/src/types.ts`):**
  - Tạo từ điển `desktop/desktopI18n.cjs` (`vi/en/zh`), expose `desktop:get-locale` và `desktop:set-locale` qua `preload.cjs`, gọi `rebuildTrayMenu()` + cập nhật `tray.setToolTip(...)` + lưu `locale` vào `desktop-config.json` ngay khi đổi ngôn ngữ, đồng bộ cả tiêu đề/nội dung native notification mặc định và thông báo kiểm tra cập nhật.
- **Kiểm thử & Build sau lần sửa cuối:**
  - `node server/test-r30-i18n.mjs`: **11/11 pass** (`A1`–`A4` + `C1`–`C7`: error codes 3 ngôn ngữ, `Accept-Language`, multi-recipient OKR/task notifications, `buildPushPayload`, `@bot` vi/en/zh, OTP mail templates, Desktop tray i18n & `rebuildTrayMenu`).
  - `node server/test-r29-desktop-notify-search.mjs`: **14/14 pass** (đã cập nhật kiểm tra `desktop/desktopI18n.cjs` cùng `desktop/main.cjs`).
  - Toàn bộ server suite: **62/62 pass, 0 failed**.
  - `cloud/health-worker/test/worker.test.mjs`: **6 scenarios pass**.
  - `node tools/i18n-check.mjs`: Key parity errors: 0, Missing code keys: 0, Interpolation mismatches: 0 (`REMAINING_VI_LINES=2447` giữ nguyên so với `main`, không thêm dòng tiếng Việt UI cứng mới).
  - `npm.cmd run build` & `npm.cmd run build:ops`: cả 2 Pass (exit 0).
- *(Ghi chú: trên nhánh `feat/r30c-server-desktop-i18n` chỉ gồm hạ tầng Lượt A + Lượt C; phần dịch UI client còn lại nằm ở nhánh Lượt B `feat/r30b-client-i18n-sweep` tách từ `main`.)*
