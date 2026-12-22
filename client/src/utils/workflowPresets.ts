export const WORKFLOW_PRESET_TEMPLATES = [
  {
    id: 'preset-vat-expense',
    name: 'Đề nghị chi tiền & Hóa đơn VAT',
    type: 'expense',
    group_name: 'Tài chính',
    icon_key: 'receipt',
    badge: 'Phổ biến',
    description: 'Tự động chia luồng Kế toán (có VAT) / Hành chính (không VAT), gửi thẻ Chat & ghi sổ.',
    form_schema: [
      { key: 'payment_method', label: 'Hình thức thanh toán', type: 'select', options: ['Chuyển khoản công ty', 'Tạm ứng cá nhân'], required: true },
      { key: 'has_vat', label: 'Xuất hóa đơn VAT?', type: 'select', options: ['Có xuất VAT', 'Không VAT'], required: true },
      { key: 'bank_info', label: 'Ngân hàng & Số tài khoản', type: 'text', required: false },
      { key: 'note', label: 'Nội dung chi chi tiết', type: 'textarea', required: true },
    ],
    process_graph: {
      version: 1,
      start_label: 'Nhân sự gửi đề nghị chi',
      nodes: [
        { id: 'ap-mgr-1', type: 'approver', label: 'Quản lý trực tiếp duyệt', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
        {
          id: 'cr-vat-1',
          type: 'condition_router',
          label: 'Rẽ nhánh theo hóa đơn VAT',
          branches: [
            {
              id: 'br-vat-yes',
              name: 'Có xuất VAT',
              priority: 1,
              is_default: false,
              conditions: { logic: 'and', rules: [{ field: 'has_vat', operator: 'eq', value: 'Có xuất VAT' }] },
              nodes: [
                { id: 'ap-dir-1', type: 'approver', label: 'Giám đốc duyệt ngân sách', approver_role: 'admin', approver_id: '', threshold_min_vnd: 10000000 },
                { id: 'hd-kt-1', type: 'handler', label: 'Kế toán kiểm tra VAT & Lập lệnh chi', approver_role: 'admin', approver_id: '', threshold_min_vnd: 0 },
                { id: 'au-chat-vat', type: 'action_chat', label: 'Báo Kênh Tài chính khi duyệt xong', channel_id: 'ch-general', trigger_timing: 'on_approved', message_template: 'Đã duyệt chi (Có VAT): {{title}} · {{amount_vnd}} đ' },
              ],
            },
            {
              id: 'br-vat-no',
              name: 'Tạm ứng / Không VAT (Mặc định)',
              priority: 2,
              is_default: true,
              nodes: [
                { id: 'hd-hr-1', type: 'handler', label: 'Hành chính chi tiền mặt', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
                { id: 'cc-fin-1', type: 'cc', label: 'Gửi CC Kế toán đối soát', cc_user_ids: [] },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'preset-leave',
    name: 'Xin nghỉ phép & Công tác',
    type: 'leave',
    group_name: 'Nhân sự',
    icon_key: 'plane',
    badge: 'Nhân sự',
    description: 'Nghỉ dài ngày (> 2 ngày) tự động trình thêm Ban giám đốc và đồng bộ Bảng chấm công.',
    form_schema: [
      { key: 'leave_kind', label: 'Loại nghỉ', type: 'select', options: ['Nghỉ phép năm', 'Nghỉ việc riêng', 'Đi công tác'], required: true },
      { key: 'date_span', label: 'Khoảng thời gian nghỉ', type: 'date_range', required: true },
      { key: 'days', label: 'Số ngày nghỉ', type: 'number', required: true },
      { key: 'handover', label: 'Người bàn giao công việc', type: 'user', required: false },
    ],
    process_graph: {
      version: 1,
      start_label: 'Nhân viên gửi đơn nghỉ',
      nodes: [
        { id: 'ap-lead-lv', type: 'approver', label: 'Trưởng bộ phận phê duyệt', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
        {
          id: 'cr-lv-days',
          type: 'condition_router',
          label: 'Kiểm tra thời lượng nghỉ',
          branches: [
            {
              id: 'br-lv-long',
              name: 'Nghỉ dài từ 3 ngày trở lên',
              priority: 1,
              is_default: false,
              conditions: { logic: 'and', rules: [{ field: 'days', operator: 'gte', value: '3' }] },
              nodes: [
                { id: 'ap-gd-lv', type: 'approver', label: 'Ban Giám đốc phê duyệt', approver_role: 'admin', approver_id: '', threshold_min_vnd: 0 },
                { id: 'au-chat-lv', type: 'action_chat', label: 'Thông báo lịch nghỉ lên Nhóm', channel_id: 'ch-general', trigger_timing: 'on_approved', message_template: '{{requester}} nghỉ {{days}} ngày ({{leave_kind}})' },
              ],
            },
            {
              id: 'br-lv-short',
              name: 'Nghỉ ngắn ngày (Mặc định)',
              priority: 2,
              is_default: true,
              nodes: [{ id: 'cc-hr-lv', type: 'cc', label: 'CC Bộ phận Nhân sự cập nhật công', cc_user_ids: [] }],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'preset-purchase',
    name: 'Mua sắm & Cấp phát Thiết bị',
    type: 'purchase',
    group_name: 'Vận hành',
    icon_key: 'laptop',
    badge: 'Vận hành',
    description: 'Kèm bảng kê chi tiết thiết bị tự tính tổng tiền và tự tạo Task bàn giao IT.',
    form_schema: [
      { key: 'dept', label: 'Bộ phận sử dụng', type: 'department', required: true },
      { key: 'items', label: 'Bảng kê thiết bị cần mua', type: 'table', columns: ['Tên thiết bị', 'Số lượng', 'Đơn giá'], required: true },
      { key: 'need_date', label: 'Ngày cần bàn giao', type: 'date', required: true },
    ],
    process_graph: {
      version: 1,
      start_label: 'Gửi đề xuất mua sắm',
      nodes: [
        { id: 'ap-pur-1', type: 'approver', label: 'Quản lý bộ phận duyệt', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
        { id: 'ap-pur-2', type: 'approver', label: 'Giám đốc duyệt ngân sách (>= 5 triệu)', approver_role: 'admin', approver_id: '', threshold_min_vnd: 5000000 },
        { id: 'au-task-it', type: 'action_task', label: 'Tự động giao việc Mua sắm & Cấp phát', trigger_timing: 'on_approved', task_title: 'Mua sắm thiết bị: {{title}}', priority: 'high', due_days: 3 },
      ],
    },
  },
  {
    id: 'preset-contract',
    name: 'Trình ký Hợp đồng Khách hàng',
    type: 'contract',
    group_name: 'Tài chính',
    icon_key: 'building',
    badge: 'Kinh doanh',
    description: 'Tự động kiểm tra giá trị hợp đồng, trình Pháp chế & Giám đốc và lưu EkoBase.',
    form_schema: [
      { key: 'partner', label: 'Tên đối tác / Khách hàng', type: 'text', required: true },
      { key: 'phone', label: 'SĐT liên hệ', type: 'phone', required: false },
      { key: 'contract_type', label: 'Loại hợp đồng', type: 'select', options: ['Hợp đồng dịch vụ', 'Hợp đồng mua bán', 'NDA bảo mật'], required: true },
      { key: 'file_doc', label: 'Tệp dự thảo đính kèm', type: 'attachment', required: true },
    ],
    process_graph: {
      version: 1,
      start_label: 'Kinh doanh trình hợp đồng',
      nodes: [
        { id: 'hd-legal', type: 'handler', label: 'Kiểm tra điều khoản pháp lý', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
        { id: 'ap-ceo-ctr', type: 'approver', label: 'Giám đốc phê duyệt ký kết', approver_role: 'admin', approver_id: '', threshold_min_vnd: 0 },
        { id: 'au-mail-ctr', type: 'action_email', label: 'Gửi Email xác nhận hoàn tất ký', trigger_timing: 'on_approved', subject_template: 'Hợp đồng đã duyệt ký: {{partner}}', body_template: 'Đề xuất {{title}} giá trị {{amount_vnd}} đ đã được phê duyệt.' },
      ],
    },
  },
  {
    id: 'preset-attendance',
    name: 'Giải trình Chấm công & Quên Check-In',
    type: 'attendance_correction',
    group_name: 'Nhân sự',
    icon_key: 'clock',
    badge: 'Chấm công',
    description: 'Cập nhật lại giờ công hợp lệ khi được quản lý xác nhận.',
    form_schema: [
      { key: 'work_date', label: 'Ngày cần giải trình', type: 'date', required: true },
      { key: 'fix_type', label: 'Lý do giải trình', type: 'select', options: ['Quên chấm công vào', 'Quên chấm công ra', 'Gặp khách hàng ngoài'], required: true },
      { key: 'detail', label: 'Mô tả chi tiết', type: 'textarea', required: true },
    ],
    process_graph: {
      version: 1,
      start_label: 'Nhân sự gửi giải trình công',
      nodes: [
        { id: 'ap-att-1', type: 'approver', label: 'Quản lý trực tiếp xác nhận', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
      ],
    },
  },
];
