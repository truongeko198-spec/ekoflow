# R24 — Phê duyệt: gom về một engine duy nhất

Vai trò: đội code. Chỉ module Phê duyệt (và chỗ khác đang gọi nó). Làm sau R23.

## Vấn đề gốc
Đang tồn tại 2 đường: đường cũ (`POST /api/approvals`, `PATCH /api/approvals/:id/decide`, server/index.mjs ~2616, ~2688) và engine workflow (server/routes/workflows.mjs). Đường cũ bỏ qua các bước duyệt:
- không check org, không check `pending`, không chặn tự duyệt;
- không trừ phép, OT cứng +120 phút (~2711).

Chat card (ChatView.tsx ~1894), App.tsx ~403 và ~543, ApprovalsView ~358-370 và ~394, AttendanceView ~374 vẫn gọi đường cũ.

## Yêu cầu
1. Đường cũ thành lớp mỏng gọi engine:
   - `POST /api/approvals` → tạo qua `POST /approvals/request` với template tương ứng (leave/ot/expense/general…), có kiểm số dư phép.
   - `decide` → tìm bước hiện tại mà user được duyệt, rồi gọi decide-step. Không có bước nào → 403.
   - Xoá hẳn logic duyệt cũ. Toàn bộ client chuyển sang API mới.
2. `canDecideStep` (workflows.mjs ~133-147):
   - admin KHÔNG được duyệt thay bước của người khác, trừ khi dùng hành động "Duyệt thay (admin)" có ghi log lý do;
   - bỏ miễn trừ tự duyệt cho admin (~830);
   - uỷ quyền phải áp cả bước theo `approver_role`.
3. Ký song song / hoặc-ký:
   - lưu `multi_mode` (`and`|`or`) và `sla_hours` vào `approval_steps` (engine đã sinh ở workflowEngine.mjs ~187);
   - bước `and` cần mọi người duyệt; bước `or` cần một người;
   - quá SLA thì nhắc người duyệt (thông báo + tin bot), quá 2×SLA thì báo người tạo.
4. Gửi lại (resubmit, ~932):
   - cho sửa trường form và số tiền;
   - đánh giá lại nhánh điều kiện, kiểm lại số dư phép, sinh lại các bước.
5. Hiệu lực cuối khi đơn được duyệt (`applyFinalEffects`, ~165-190):
   - nghỉ nhiều ngày thì tạo đủ bản ghi từng ngày, bỏ qua cuối tuần/ngày lễ theo nhóm chấm công;
   - nghỉ 0.5 ngày ghi đúng nửa ca (sáng/chiều);
   - kiểm số dư lần nữa ngay lúc duyệt, trong transaction.
6. Thu hồi đơn đã duyệt: người tạo gửi yêu cầu huỷ, đi qua bước duyệt huỷ (1 bước: người duyệt cuối). Duyệt huỷ thì hoàn số dư phép và xoá bản ghi nghỉ.
7. Thêm người ký (add-sign): người duyệt hiện tại thêm 1 người duyệt trước hoặc sau mình, có lý do. Log vào timeline.
8. Thẻ duyệt trong chat:
   - insert card thì broadcast `message:created` (~725);
   - nút Duyệt/Từ chối trên card gọi engine mới, chỉ hiện với đúng người duyệt bước hiện tại;
   - card tự cập nhật trạng thái khi đơn đổi.
9. Client:
   - `handleLegacyDecide`, `handleAddComment` (ApprovalsView ~393, 449) thêm try/catch và toast;
   - ngày mặc định của uỷ quyền (~153) dùng ngày giờ VN, không dùng `toISOString().slice(0,10)`.

## Nghiệm thu
- `server/test-r24-approvals-engine.mjs` phải kiểm:
  - duyệt qua đường cũ không nhảy cóc bước;
  - admin không tự duyệt đơn của mình;
  - bước `and` cần đủ 2 người;
  - SLA quá hạn sinh thông báo;
  - nghỉ 3 ngày (có 1 thứ Bảy) tạo đúng 2 bản ghi và trừ 2 ngày phép;
  - thu hồi hoàn phép;
  - add-sign chèn bước;
  - card chat có broadcast.
- Chạy lại toàn bộ test cũ (`test-r11-approvals-pro`, `test-m2-*`…). Test nào phụ thuộc đường cũ thì sửa và ghi lý do.
- `npm run build` sạch. Ghi "Kết quả".

## Kết quả
- **Test R24**: `node server/test-r24-approvals-engine.mjs` — **10/10 pass** (T1 migration đơn cũ & chặn nhảy cóc/tự duyệt qua đường cũ; T2 chặn admin tự duyệt & duyệt thay ngầm, buộc `admin_override` kèm lý do + audit/timeline; T3 uỷ quyền áp dụng cho cả `approver_role` & `approver_id` và chặn uỷ quyền hết hạn; T4 song song `and`/`or`; T5 SLA quá hạn 1×SLA nhắc người duyệt + tin bot & 2×SLA báo người tạo; T6 gửi lại cho sửa trường/số tiền và đánh giá lại nhánh; T7 nghỉ phép nhiều ngày bỏ qua cuối tuần/ngày lễ, nghỉ 0.5 ngày ghi nửa ca, kiểm tra lại quỹ phép trong transaction; T8 thu hồi đơn đã duyệt hoàn phép & xoá checkin; T9 add-sign trước/sau kèm lý do vào timeline; T10 thẻ chat duyệt broadcast WS `message:created` & `message:updated`).
- **Toàn bộ test server**: **48/48 pass** (`server/test.mjs` + toàn bộ `server/test-*.mjs`, bao gồm `test-r11-approvals-pro`, `test-m2-attendance-approvals`, `test-r17-workflow-dag-clean-arch`, `test-phase1`, `test-phase2`, `test-phase3`, `test-enterprise-mesh`, `test-r20`..`test-r24`).
- **Test cũ phải sửa (do phụ thuộc hành vi đường cũ đã bỏ)**:
  - `server/test-phase3.mjs` (dòng 137–162): trước đây tạo đơn nghỉ vào Thứ 7 `2026-11-28` và dùng `manager` duyệt 1 phát xuyên qua quy trình `wf-leave` 2 bước. Đã sửa sang ngày làm việc Thứ 6 `2026-11-27` và duyệt đủ 2 bước (`u-giahuy` → `u-linhchi`); đã xác minh pass trên DB sạch (`EKOFLOW_DATA_ROOT` tạm).
  - `server/test-enterprise-mesh.mjs` (dòng 149–168): trước đây dựa vào bug cũ của `POST /api/approvals` (bắn thông báo toàn cục xuyên org tới mọi admin khi user ở org mới tạo đơn). Đã sửa để test thông báo bước 1 trong cùng `org-ekotech` (`u-ducminh` tạo → `u-giahuy` nhận thông báo); đã xác minh pass trên DB sạch.
- **Build**: `npm.cmd run build` (0 lỗi TypeScript/Vite) và `npm.cmd run build:ops` (0 lỗi).
- **Files đã sửa / thêm**:
  - `server/db.mjs`: thêm cột `approval_steps` (`multi_mode`, `sla_hours`, `due_at`, `sla_warned_at`, `sla_escalated_at`, `override_by`, `override_reason`, `added_by`) & `approvals` (`applied_effects_json`, `cancel_reason`), hàm dùng chung `getEligibleApproversForStep`, `canUserDecideStep`, migration khởi động `migrateLegacyPendingApprovals()`, và làm giàu `can_decide` / `current_step_approvers` trong `getBootstrapData`.
  - `server/utils/workflowEngine.mjs`: hỗ trợ `approver_ids`, `multi_mode` (`and`/`or`), `sla_hours`, và lọc tự duyệt trên `approver_ids`.
  - `server/routes/workflows.mjs`: hợp nhất engine (`createApprovalRequestCore`, `decideApprovalStepCore`), sửa `canUserDecideStep`, hỗ trợ `and`/`or`, SLA worker 60s + `POST /api/approvals/check-sla`, `resubmit` cho sửa trường & đánh giá lại nhánh, `add-sign`, `request-cancel`, `applyFinalEffects`/`revertFinalEffects` trong transaction theo nhóm chấm công, và broadcast `message:created`/`message:updated` bằng `serializeMessageForBroadcast`.
  - `server/index.mjs`: thay `POST /api/approvals` và `PATCH /api/approvals/:id/decide` bằng wrapper mỏng gọi thẳng `workflowsRouter.approvalEngine`; hỗ trợ nghỉ nửa ngày `0.5` trong `buildTimesheetData` và `/api/calendar`.
  - `client/src/types.ts`, `client/src/api.ts`: cập nhật type, thêm `addSignApproval` & `requestCancelApproval`, xoá `createApproval` & `decideApproval` cũ.
  - `client/src/components/SkillCardMessage.tsx`, `client/src/views/ChatView.tsx`, `client/src/App.tsx`, `client/src/views/HomeView.tsx`, `client/src/views/AttendanceView.tsx`, `client/src/views/ApprovalsView.tsx`: chuyển toàn bộ chỗ gọi cũ sang engine mới, thêm nhập lý do từ chối, gating đúng người duyệt bước hiện tại, bỏ `handleLegacyDecide`, thêm `try/catch` + toast tiếng Việt cho thao tác & `handleAddComment`, sửa ngày mặc định uỷ quyền theo giờ VN (`vnTodayIso`), bổ sung UI Add-Sign / Admin Override / sửa & gửi lại / yêu cầu huỷ đơn / badge `and` & SLA.
  - `server/test-r24-approvals-engine.mjs`: bộ test kiểm nghiệm R24 (10/10).
- **Ngoài phạm vi**:
  - `client/src/views/ApprovalsView.tsx` còn `loadWorkflows` và `loadDelegations` nuốt lỗi im lặng (`.catch(() => {})` không thay thế trong R24 ngoài các thao tác hành động/comment chính); ghi nhận để cân nhắc hiển thị banner cảnh báo tải danh mục nếu cần.
- **Phần chưa làm**: Không còn hạng mục nào trong R24.

