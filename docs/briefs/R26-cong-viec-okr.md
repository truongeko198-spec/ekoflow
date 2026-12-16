# R26 — Công việc (hoàn thiện sau R20) & OKR

Vai trò: đội code. Chỉ Tasks + OKR. Làm sau R25. R20 đã làm: nhiều người phụ trách, người theo dõi, chế độ hoàn thành, lặp lại, nhắc giờ VN, subtask. Round này hoàn thiện phần còn lại để ngang Lark Tasks.

## Tasks — đối chiếu Lark (đã xem trực tiếp app Lark trên máy)
Lark Tasks có:
- Sidebar: Đã sở hữu, Đã đăng ký (theo dõi), Hoạt động, Truy cập nhanh (Tất cả / Đã tạo / Đã chỉ định / Đã hoàn thành), Danh sách tác vụ + Nhóm.
- Bảng có thanh công cụ: lọc loại, Bộ lọc, Sắp xếp, Phân nhóm theo, Hiện/ẩn tác vụ con, Tuỳ chỉnh cột.
- Cột: tiêu đề (số subtask x/y, breadcrumb task cha, số bình luận), Chủ sở hữu (nhiều avatar +N), Thời gian bắt đầu, Ngày đến hạn (icon chuông nhắc, icon lặp, đỏ khi quá hạn), Danh sách, Người tạo.
- Mọi ô sửa trực tiếp trong bảng. Dòng cha có nút bung/thu subtask.
- Panel chi tiết bên phải có:
  - nút "Đánh dấu hoàn thành";
  - link nguồn "Đã tạo trong trò chuyện: X";
  - chủ sở hữu + chế độ hoàn thành, hạn + nhắc;
  - thêm vào danh sách, mô tả, subtask, tệp đính kèm;
  - khối Bình luận + nhật ký hoạt động chung một dòng thời gian, composer có định dạng, emoji, @, ảnh, file;
  - người đăng ký + nút thêm;
  - thanh trên: theo dõi, chia sẻ, mở cửa sổ mới, menu "...".

## Yêu cầu
1. **Nhật ký hoạt động**: bảng `task_activities` ghi mọi thay đổi (tạo, đổi tiêu đề, hạn, người phụ trách, trạng thái, mở lại, thêm/xoá subtask, đính kèm), có người và thời gian. Hiển thị xen kẽ với bình luận theo thời gian như Lark.
2. **Bình luận**:
   - @mention gửi thông báo, bấm vào mở đúng task;
   - sửa/xoá bình luận của mình;
   - đính kèm ảnh/file;
   - người được @ tự thành người theo dõi.
3. **Danh sách & nhóm**:
   - Danh sách tác vụ (task list) độc lập với project, một task thuộc nhiều danh sách;
   - danh sách có Section (nhóm cột), kéo task giữa các section;
   - danh sách có thành viên và quyền (xem/sửa).
4. **Bảng kiểu Lark**:
   - sửa ô trực tiếp (tiêu đề, người, ngày, danh sách);
   - lọc nhiều điều kiện, sắp xếp, phân nhóm (theo người, hạn, danh sách, trạng thái), ẩn/hiện subtask, chọn cột;
   - lưu cấu hình view theo user.
5. **Kanban**: kéo thả đổi cả thứ tự trong cột (`position` dạng fractional index). Lỗi 409 "đang bị chặn bởi task phụ thuộc" thì toast + trả thẻ về chỗ cũ (TasksView.tsx ~467-469 đang không await/catch).
6. **Timeline/Gantt**:
   - thanh từ start tới due, kéo để đổi ngày, mũi tên phụ thuộc;
   - zoom ngày/tuần/tháng;
   - bỏ dải 14 ngày cố định; sửa key ngày dùng `toISOString` (~769) sang ngày VN.
7. **Tạo task từ chat**: menu tin nhắn có "Tạo tác vụ", điền sẵn nội dung và link về tin gốc. Task hiện "Đã tạo trong trò chuyện: <kênh>", bấm thì nhảy tới tin.
8. Hoàn tất task thì có hiệu ứng nhẹ (check có lò xo) và toast "Hoàn tác" 5 giây. Đây là chỗ Lark làm tốt: bấm nhầm hoàn thành được cứu ngay.
9. `patchTaskMeta` (~1338, 1424): optimistic update + catch + hoàn tác; ô nhập dùng giá trị có kiểm soát để không bị cũ sau broadcast.

## OKR (client/src/views/GoalsView.tsx, server/routes/workPro.mjs)
1. UI sửa OKR:
   - đổi tiêu đề, người phụ trách, chu kỳ;
   - trạng thái on_track/at_risk/off_track/done;
   - thêm/sửa/xoá nhiều KR khi tạo và khi sửa;
   - xoá OKR, gỡ task đã liên kết. API đã có ở api.ts ~845-848 nhưng chưa có UI.
2. KR có `start`/`target`/`current` + đơn vị (%, số, tiền, có/không). Tiến độ tính từ 3 số này. KR có thể gắn task để tự tính theo tỷ lệ task hoàn thành.
3. Tiến độ OKR cha cuộn lên từ OKR con có `parent_okr_id` (bình quân có trọng số). Hiện cây căn chỉnh (alignment).
4. Check-in:
   - validate `kr_id` thuộc OKR (~497);
   - check-in kèm điểm tự tin + ghi chú, có lịch sử check-in;
   - nhắc check-in hằng tuần.
5. Quản lý chu kỳ (quý/năm), bỏ cứng 'Q4 2026' (~315). Mặc định là chu kỳ hiện tại theo giờ VN.
6. Quyền xoá OKR: chủ OKR hoặc admin (không dùng `approval:decide`, ~359).
7. `handleCreateOkr`/`handleLinkTask`/`loadAll` (~86-131): try/catch + toast.

## Nghiệm thu
- `server/test-r26-tasks-okr.mjs` phải kiểm:
  - activity log ghi đổi hạn/người/trạng thái;
  - @mention trong bình luận sinh thông báo và thêm người theo dõi;
  - task thuộc 2 danh sách, kéo đổi section;
  - kanban reorder lưu `position`;
  - kéo thả bị chặn trả 409;
  - tạo task từ tin nhắn có link nguồn;
  - KR start/target/current tính đúng %;
  - OKR cha cuộn tiến độ từ 2 con;
  - check-in sai `kr_id` bị 400.
- Chạy lại `test-r20-lark-tasks-pro` và các test cũ, `npm run build` sạch. Ghi "Kết quả".

## Kết quả
- **Phạm vi lượt 1 (Phần A — Tasks)**: Đã hoàn thành đủ Yêu cầu 1–9 (đã nghiệm thu).
- **Phạm vi lượt 2 (Phần B — OKR + 3 sửa lỗi Phần A)**: Đã hoàn thành đủ **Yêu cầu OKR 1–7** và **3 lỗi Phần A CEO chỉ ra**:
  - **Sửa 3 lỗi Phần A**:
    1. Tạo `client/src/utils/vnDate.ts` dùng chung `vnTodayIso()`, `getCurrentVnQuarter()`, `getVnCycleOptions()` theo múi giờ `Asia/Ho_Chi_Minh`. Sửa `client/src/components/tasks/TaskSchedulePopover.tsx` (dòng ~105, ~113), `client/src/views/ChatView.tsx` (dòng ~435) và `client/src/components/mail/LarkMailComposer.tsx` (dòng ~325) khỏi `new Date().toISOString().slice(0, 10)` cho ngày hôm nay. Đã grep toàn bộ `client/src`: không còn chỗ nào dùng `new Date().toISOString().slice(0, 10)` làm ngày hôm nay.
    2. Sửa 2 `.catch(() => {})` tại `client/src/views/TasksView.tsx` (`getTaskViewPrefs` dòng ~207 và `getTaskActivities` dòng ~386) thành `showToast(..., 'err')` tiếng Việt rõ ràng.
  - **Hoàn thiện Phần B — OKR (mục 1–7)**:
    1. **UI sửa/xóa OKR & liên kết task**: Modal tạo/sửa OKR đầy đủ (`objective`, `owner_id`, `owner_dept`, `quarter`, `status`: `on_track|at_risk|off_track|done`, `progress_mode`, `weight`, `parent_okr_id`, thêm/sửa/xóa tối đa 10 KR), nút xóa OKR có xác nhận 2 bước, nút gỡ `×` trên từng task đã liên kết và chọn gắn task theo toàn OKR hoặc từng KR.
    2. **KR metric (`start`/`target`/`current` + đơn vị + auto task)**: Chuẩn hóa `percent | number | currency | boolean`, tính `%` tự động (hỗ trợ cả mục tiêu tăng và giảm, boolean 0/1) trong `normalizeKeyResults` / `computeKrProgress`, hỗ trợ gắn task theo `okr_kr_id` hoặc bật `auto_from_tasks`.
    3. **OKR cha cuộn từ con & Cây căn chỉnh**: `computeOkrWithProgress` tự động cuộn tiến độ OKR cha theo bình quân có trọng số từ các OKR con (`parent_okr_id`, `weight`) kèm chống vòng lặp; bổ sung chế độ xem **Cây căn chỉnh** (`okr-alignment-tree`) trong `GoalsView.tsx`.
    4. **Check-in & nhắc tuần**: Validate `kr_id` thuộc OKR (trả HTTP `400` nếu sai `kr_id` trong `POST /api/okrs/:id/checkins`), hỗ trợ check-in theo `current` hoặc `%` kèm `confidence` + `note` + lịch sử + `current_value`; thêm `runScheduledOkrReminders` chạy định kỳ trong scheduler và endpoint `POST /api/okrs/reminders/run-now`.
    5. **Quản lý chu kỳ theo giờ VN**: Bỏ cứng `'Q4 2026'`, thay bằng `getCurrentVnQuarter()` + `GET /api/okrs/cycles` và bộ lọc chu kỳ quý/năm trên `GoalsView.tsx`.
    6. **Quyền xóa OKR**: `DELETE /api/okrs/:id` chỉ cho phép chủ sở hữu (`row.owner_id === req.user.id`) hoặc quản trị viên (`hasPermission(db, req.user, '*')`), bỏ quyền `approval:decide`. (Đã cập nhật test tương ứng tại `server/test-enterprise-upgrade.mjs`).
    7. **Xử lý lỗi `GoalsView.tsx`**: Bọc `try/catch` + toast tiếng Việt (`tone: 'ok' | 'err'`) cho toàn bộ hành động (`loadAll`, tạo/sửa/xóa OKR, gắn/gỡ task, check-in, nhắc tuần, CRM deals).
- **Test Phần A + B (`server/test-r26-tasks-okr.mjs`)**: Pass **12/12** nhóm kiểm thử (`Tasks` T1–T7 + `OKR` T8–T12):
  - T1–T7 (Tasks): activity log, `@mention` bình luận + follower + sửa/xóa, danh sách + section + nhiều-nhiều + quyền, Kanban fractional `position`, dependency 409 blocker, tạo task từ chat có link nguồn, view prefs theo user.
  - T8: KR `start`/`target`/`current` (tăng, giảm, boolean), `auto_from_tasks` gắn/gỡ task theo KR, chu kỳ mặc định VN khớp `GET /api/okrs/cycles`.
  - T9: OKR cha cuộn bình quân có trọng số từ 2 OKR con (`70%` -> `80%` sau check-in con).
  - T10: Check-in sai `kr_id` trả `400`; check-in đúng `kr_id` + `current` tính `%` và lưu lịch sử (`current_value`).
  - T11: Sửa đầy đủ OKR + phân quyền xóa (non-owner member `403`, manager `approval:decide` `403`, owner `200`, org admin `*` `200`).
  - T12: Nhắc check-in OKR hằng tuần gửi `okr_checkin_reminder` cho OKR quá hạn và chống gửi trùng trong cooldown.
- **Test R20 (`server/test-r20-lark-tasks-pro.mjs`)**: Pass **6/6**.
- **Test Enterprise Upgrade (`server/test-enterprise-upgrade.mjs`)**: Pass **32/32**.
- **Test hồi quy toàn hệ thống (`node server/test.mjs` + toàn bộ `server/test-*.mjs`)**: **50/50 PASSED, 0 FAILED**.
- **Build (`npm.cmd run build` & `npm.cmd run build:ops`)**: Exit code **0** (không lỗi TypeScript/Vite).
- **File đã sửa / tạo mới (cả Phần A & Phần B)**:
  - `server/db.mjs`
  - `server/routes/taskLists.mjs` (mới — Phần A)
  - `server/routes/workPro.mjs`
  - `server/utils/guards.mjs`
  - `server/index.mjs`
  - `server/test-r26-tasks-okr.mjs`
  - `server/test-enterprise-upgrade.mjs`
  - `client/src/utils/vnDate.ts` (mới — Phần B)
  - `client/src/types.ts` (Phần A)
  - `client/src/api.ts`
  - `client/src/api/workExt.ts`
  - `client/src/components/QuickTaskModal.tsx`
  - `client/src/components/SlashSkillModal.tsx`
  - `client/src/components/tasks/TaskSchedulePopover.tsx`
  - `client/src/components/tasks/LarkTaskTable.tsx` (mới — Phần A)
  - `client/src/components/tasks/TaskGanttView.tsx` (mới — Phần A)
  - `client/src/components/mail/LarkMailComposer.tsx`
  - `client/src/views/ChatView.tsx`
  - `client/src/views/TasksView.tsx`
  - `client/src/views/GoalsView.tsx`
  - `client/src/App.tsx`
- **Chưa làm / Ghi chú**:
  - Việc kiểm bấm UI trực tiếp trên trình duyệt cho GoalsView (OKR edit/delete, Alignment Tree, check-in drawer) chưa mở browser QA riêng sau build (đã xác minh qua TypeScript/Vite build và 50 bộ test server).

