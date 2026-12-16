# R25 — Chấm công: tính công chính xác

Vai trò: đội code. Chỉ module Chấm công. Làm sau R24. Múi giờ chuẩn: Asia/Ho_Chi_Minh.

## Lỗi phải sửa
1. `computeShiftMetrics` (server/db.mjs ~2432) chỉ lấy phút-trong-ngày của giờ ra, bỏ qua ngày. Hậu quả: quên check-out sáng hôm sau mới bấm thì `early_leave` khổng lồ.
   - Tính theo timestamp đầy đủ.
   - Hỗ trợ ca qua đêm (bỏ chặn start >= end ở `validateShiftInput`, workflows.mjs ~1120; ca có cờ `overnight`).
   - Thêm thời gian ân hạn về sớm (`early_grace_minutes`).
2. `/api/checkins/toggle` (index.mjs ~2801): ca mở không bao giờ tự đóng.
   - Ca mở quá `shift_end + 4h` thì tự đóng, gắn cờ `missing_checkout` và nhắc người dùng làm đơn bổ sung.
   - Lần bấm kế tiếp luôn mở ca mới của ngày đó.
   - Một ngày nhiều lượt vào/ra: lưu từng lượt (punch), metric tính từ lượt vào đầu tiên tới lượt ra cuối cùng.
3. `buildTimesheetData` (~2865):
   - query user phải lọc org;
   - ngày nhiều lượt không ghi đè nhau;
   - `lateDays` tính theo ngày;
   - ngày thiếu check-out → 0 công + cờ cần bổ sung (bỏ kiểu cho cứng 4 giờ);
   - nghỉ trưa lấy theo `lunch_minutes` của ca;
   - tính ngày vắng, ngày lễ, ngày nghỉ theo lịch, cuối tuần theo nhóm chấm công. Bảng công có trạng thái: Đủ công / Đi muộn / Về sớm / Vắng / Nghỉ phép / Lễ / Thiếu check-out.
4. GPS/Wi-Fi (server/routes/attendanceGroups.mjs ~216-233):
   - nhận thêm `accuracy`, từ chối khi accuracy > 100m;
   - ghi IP; nếu nhóm có danh sách IP văn phòng thì cho phép xác thực theo IP trên web (Wi-Fi BSSID chỉ đọc được ở desktop);
   - `allow_offsite` thì vẫn nhận nhưng đánh dấu ngoài vùng, hiện trong báo cáo quản lý.
5. Đơn bổ sung công (workflows.mjs ~1200):
   - mẫu nhanh "Quên check-out" và "Quên check-in";
   - giới hạn số đơn/tháng theo nhóm (mặc định 3);
   - xem trước công sau khi sửa;
   - khi duyệt: tính lại metric thật, không gán cứng `late_minutes=0`.

## Bổ sung
- Loại phép cấu hình được (năm, ốm, cưới, tang, không lương, bù) với số ngày, cộng dồn theo tháng, chuyển năm, hết hạn.
- OT được duyệt thì quy đổi thành phép bù (tuỳ chọn theo nhóm).
- Lịch lễ theo nhóm áp vào bảng công.

## Nghiệm thu
- `server/test-r25-attendance.mjs`, dùng thời gian giả lập, phải kiểm:
  - ca 22:00-06:00;
  - quên check-out rồi tự đóng;
  - 3 lượt vào/ra trong ngày;
  - bảng công tháng có ngày vắng, ngày lễ, nghỉ phép;
  - nghỉ trưa theo ca;
  - đơn quên check-out được duyệt thì metric đúng;
  - GPS accuracy kém bị từ chối;
  - org B không thấy người của org A trong bảng công.
- Chạy lại test cũ (`test-m2-*`, …), `npm run build` sạch. Ghi "Kết quả".

## Kết quả
- **Trạng thái**: Hoàn thành R25 (múi giờ chuẩn `Asia/Ho_Chi_Minh`, tương thích ngược với dữ liệu `checkins` cũ trong DB).
- **Test R25 mới (`server/test-r25-attendance.mjs`)**: Pass **9/9** kịch bản (`EKOFLOW_TEST_CLOCK=1`):
  1. Ca qua đêm 22:00–06:00 (`overnight: true`), `early_grace_minutes`, và chặn tạo ca `start >= end` nếu thiếu cờ `overnight`.
  2. Tự động đóng ca mở quá `shift_end + 4h` (`missing_checkout = 1`, gửi thông báo làm đơn bổ sung, lần bấm tiếp mở ca mới).
  3. Chấm nhiều lượt trong 1 ngày (3 cặp vào/ra), tính metric từ lượt vào đầu đến lượt ra cuối, đếm công đúng 1 ngày.
  4. Nghỉ giữa ca theo `lunch_minutes` của ca (90p), bảng công đủ trạng thái (lễ QG + ngày nghỉ nhóm, nghỉ phép, vắng, cuối tuần).
  5. Giải trình công: mẫu nhanh (`forgot_checkout`, `forgot_checkin`, `both`), `/api/attendance/corrections/preview`, tính lại metric thật khi duyệt (`late_minutes`/`early_leave_minutes` thật, không gán cứng `0`), hạn mức tháng (`max_corrections_per_month`, mặc định 3).
  6. GPS `accuracy > 100m` bị từ chối (400), xác thực theo dải IP văn phòng (`ip_rules`), đánh dấu `is_offsite` khi bật `allow_offsite` và hiển thị ở `/api/attendance/offsite-report`.
  7. Cô lập dữ liệu đa tổ chức trong `/api/attendance/timesheet` và `/api/attendance/export/csv` (Org B không thấy nhân sự Org A).
  8. Cấu hình 6 loại phép (`annual`, `sick`, `marriage`, `bereavement`, `unpaid`, `comp`), tích lũy/kết chuyển quỹ phép (`/api/attendance/leave-balances/accrue`), quy đổi OT thành phép bù theo nhóm (`ot_to_comp_leave`, `ot_comp_rate`).
  9. Hiển thị đúng bản ghi `checkins` cũ trong DB (kể cả dòng `work_date = NULL`) và toàn bộ dữ liệu demo seeded.
- **Test hồi quy toàn hệ thống (`node server/test.mjs` + toàn bộ `server/test-*.mjs`)**: Pass **49/49** bộ test (Failed: **0**), bao gồm `test-m2-attendance-approvals.mjs` (6/6), `test-enterprise-upgrade.mjs` (32/32), `test-r24-approvals-engine.mjs`, `test-r23-chat-core.mjs`, `test-r22-route-permissions.mjs`, `test-r21-auth-tenant.mjs`.
- **Build (`npm.cmd run build` & `npm.cmd run build:ops`)**: Sạch 0 lỗi TypeScript/Vite.
- **File đã sửa / thêm**:
  - `server/db.mjs`
  - `server/routes/attendanceGroups.mjs`
  - `server/index.mjs`
  - `server/routes/workflows.mjs`
  - `server/test-r25-attendance.mjs` (mới)
  - `client/src/types.ts`
  - `client/src/api.ts`
  - `client/src/views/AttendanceView.tsx`
  - `client/src/views/admin/AdminAttendanceSection.tsx`
  - `client/src/views/admin/AttendanceGroupWizard.tsx`
- **Ghi chú kỹ thuật / Ngoài phạm vi**:
  - Đã sửa bug ưu tiên nhóm chấm công trong `findUserAttendanceGroup` (`server/routes/attendanceGroups.mjs`): nhóm cấu hình riêng (`required_mode != 'all'`) được ưu tiên trước nhóm mặc định `required_mode = 'all'`, và ca gán riêng cho nhân sự (`users.shift_id`) được giữ hiệu lực khi nằm trong nhóm mặc định `all`.
  - Việc bấm UI thực tế trên trình duyệt bằng mắt chưa chạy riêng sau bước build (chỉ mới xác minh qua TypeScript, Vite production build và 49 bộ test API/E2E server).


