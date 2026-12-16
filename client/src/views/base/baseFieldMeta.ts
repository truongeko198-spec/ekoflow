import type { BaseFieldType } from '../../types';

export interface BaseFieldTypeMeta {
  type: BaseFieldType;
  label: string;
  group: 'basic' | 'advanced';
  iconName:
    | 'Type'
    | 'CircleDot'
    | 'ListChecks'
    | 'User'
    | 'Calendar'
    | 'Paperclip'
    | 'Hash'
    | 'CheckSquare'
    | 'Link2'
    | 'Phone'
    | 'Mail'
    | 'MapPin'
    | 'Barcode'
    | 'PenTool'
    | 'Gauge'
    | 'DollarSign'
    | 'Star'
    | 'GitCompare'
    | 'SearchCheck'
    | 'Sigma'
    | 'Calculator'
    | 'ListOrdered'
    | 'UserPlus'
    | 'UserCheck'
    | 'CalendarPlus'
    | 'CalendarClock';
  description: string;
}

export const BASE_FIELD_TYPES: BaseFieldTypeMeta[] = [
  { type: 'text', label: 'Văn bản', group: 'basic', iconName: 'Type', description: 'Văn bản ngắn hoặc mô tả nhiều dòng' },
  { type: 'single_select', label: 'Một lựa chọn', group: 'basic', iconName: 'CircleDot', description: 'Chọn một nhãn trạng thái hoặc danh mục' },
  { type: 'multi_select', label: 'Nhiều lựa chọn', group: 'basic', iconName: 'ListChecks', description: 'Gắn nhiều nhãn cùng lúc' },
  { type: 'person', label: 'Người', group: 'basic', iconName: 'User', description: 'Gán thành viên phụ trách trong tổ chức' },
  { type: 'date', label: 'Ngày', group: 'basic', iconName: 'Calendar', description: 'Ngày tháng theo lịch chuẩn' },
  { type: 'attachment', label: 'Tập tin đính kèm', group: 'basic', iconName: 'Paperclip', description: 'Tải lên hình ảnh, video hoặc tài liệu cục bộ' },
  { type: 'number', label: 'Số', group: 'basic', iconName: 'Hash', description: 'Số lượng, chỉ số hoặc đơn vị' },
  { type: 'checkbox', label: 'Ô kiểm', group: 'basic', iconName: 'CheckSquare', description: 'Đánh dấu hoàn thành hoặc kích hoạt' },
  { type: 'url', label: 'Liên kết', group: 'basic', iconName: 'Link2', description: 'URL và nhãn hiển thị tùy chọn' },
  { type: 'phone', label: 'Số điện thoại', group: 'basic', iconName: 'Phone', description: 'Số liên hệ bấm gọi nhanh' },
  { type: 'email', label: 'Email', group: 'basic', iconName: 'Mail', description: 'Địa chỉ email liên hệ' },
  { type: 'location', label: 'Vị trí', group: 'basic', iconName: 'MapPin', description: 'Địa chỉ hoặc khu vực triển khai' },
  { type: 'barcode', label: 'Mã vạch', group: 'basic', iconName: 'Barcode', description: 'SKU, QR hoặc mã vận đơn' },
  { type: 'signature', label: 'Chữ ký', group: 'basic', iconName: 'PenTool', description: 'Ký tên trực tiếp trên canvas' },
  { type: 'progress', label: 'Tiến độ', group: 'basic', iconName: 'Gauge', description: 'Thanh phần trăm hoàn thành 0–100%' },
  { type: 'currency_vnd', label: 'Tiền tệ', group: 'basic', iconName: 'DollarSign', description: 'Định dạng tiền tệ VNĐ gọn gàng' },
  { type: 'rating', label: 'Xếp hạng', group: 'basic', iconName: 'Star', description: 'Đánh giá từ 1 đến 5 sao' },
  { type: 'link_record', label: 'Liên kết bảng', group: 'advanced', iconName: 'GitCompare', description: 'Liên kết bản ghi từ bảng khác (1 chiều / 2 chiều)' },
  { type: 'lookup', label: 'Tra cứu (Lookup)', group: 'advanced', iconName: 'SearchCheck', description: 'Kéo giá trị từ bảng được liên kết' },
  { type: 'rollup', label: 'Tổng hợp (Rollup)', group: 'advanced', iconName: 'Sigma', description: 'Tính tổng, trung bình, đếm từ các dòng liên kết' },
  { type: 'formula', label: 'Công thức (Formula)', group: 'advanced', iconName: 'Calculator', description: 'Tính tự động theo công thức như Trang tính' },
  { type: 'auto_number', label: 'Số tự động', group: 'advanced', iconName: 'ListOrdered', description: 'Đánh số thứ tự tăng dần tự động cho mỗi bản ghi' },
  { type: 'created_by', label: 'Người tạo', group: 'advanced', iconName: 'UserPlus', description: 'Tự động ghi nhận người tạo bản ghi' },
  { type: 'updated_by', label: 'Người sửa đổi', group: 'advanced', iconName: 'UserCheck', description: 'Tự động ghi nhận người cập nhật gần nhất' },
  { type: 'created_at', label: 'Ngày tạo', group: 'advanced', iconName: 'CalendarPlus', description: 'Thời điểm tạo bản ghi' },
  { type: 'updated_at', label: 'Ngày sửa đổi gần nhất', group: 'advanced', iconName: 'CalendarClock', description: 'Thời điểm chỉnh sửa gần nhất' },
];

export const BASE_FIELD_META_MAP: Record<BaseFieldType, BaseFieldTypeMeta> = BASE_FIELD_TYPES.reduce(
  (acc, item) => {
    acc[item.type] = item;
    return acc;
  },
  {} as Record<BaseFieldType, BaseFieldTypeMeta>,
);

export const PASTEL_PILLS = [
  { bg: 'bg-blue-500/15', text: 'text-[#3B82F6]', border: 'border-blue-500/25' },
  { bg: 'bg-emerald-500/15', text: 'text-[#10B981]', border: 'border-emerald-500/25' },
  { bg: 'bg-purple-500/15', text: 'text-[#8B5CF6]', border: 'border-purple-500/25' },
  { bg: 'bg-amber-500/15', text: 'text-[#F59E0B]', border: 'border-amber-500/25' },
  { bg: 'bg-rose-500/15', text: 'text-[#F43F5E]', border: 'border-rose-500/25' },
  { bg: 'bg-cyan-500/15', text: 'text-[#06B6D4]', border: 'border-cyan-500/25' },
  { bg: 'bg-indigo-500/15', text: 'text-[#6366F1]', border: 'border-indigo-500/25' },
];

export function getPillStyle(option: string): { bg: string; text: string; border: string } {
  const normalized = option.toLowerCase();
  if (normalized.includes('done') || normalized.includes('hoàn thành') || normalized.includes('đã chi') || normalized.includes('live') || normalized.includes('duyệt') || normalized.includes('đang làm')) {
    return PASTEL_PILLS[1];
  }
  if (normalized.includes('chờ') || normalized.includes('review') || normalized.includes('brief') || normalized.includes('pending')) {
    return PASTEL_PILLS[3];
  }
  if (normalized.includes('hủy') || normalized.includes('lỗi') || normalized.includes('khẩn') || normalized.includes('quá hạn')) {
    return PASTEL_PILLS[4];
  }
  if (normalized.includes('eko') || normalized.includes('agency') || normalized.includes('sản xuất')) {
    return PASTEL_PILLS[2];
  }
  let hash = 0;
  for (let i = 0; i < option.length; i += 1) {
    hash = (hash * 31 + option.charCodeAt(i)) | 0;
  }
  return PASTEL_PILLS[Math.abs(hash) % PASTEL_PILLS.length];
}
