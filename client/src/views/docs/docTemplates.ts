import type { DocBlock } from '../../types';

export interface DocStarterTemplate {
  key: string;
  label: string;
  subtitle: string;
  doc_type: 'note' | 'wiki';
  location_space: 'drive' | 'wiki';
  folder: string;
  title: string;
  accent: string;
  blocks: DocBlock[];
}

export const DOC_STARTER_TEMPLATES: DocStarterTemplate[] = [
  {
    key: 'todo',
    label: 'To-Do List',
    subtitle: 'Danh sách đầu việc & mục tiêu tuần',
    doc_type: 'note',
    location_space: 'drive',
    folder: 'Công việc',
    title: 'To-Do List — Sprint tuần này',
    accent: '#0052FF',
    blocks: [
      { id: 'td1', type: 'h2', text: 'Ưu tiên cao hôm nay' },
      { id: 'td2', type: 'todo', text: 'Rà soát báo cáo tiến độ KOC & đối tác brand', checked: false },
      { id: 'td3', type: 'todo', text: 'Chốt tài liệu quy trình onboarding nhân sự mới', checked: false },
      { id: 'td4', type: 'callout', text: 'Mẹo: Di chuột vào dòng checklist và bấm "→ Task" để đẩy thẳng vào bảng Kanban.' },
    ],
  },
  {
    key: 'weekly',
    label: 'Weekly Status Report',
    subtitle: 'Báo cáo tổng kết tuần theo team',
    doc_type: 'wiki',
    location_space: 'wiki',
    folder: 'Báo cáo tuần',
    title: 'Weekly Status Report — Báo cáo tuần',
    accent: '#0E9F6E',
    blocks: [
      { id: 'wk1', type: 'h2', text: '1. Kết quả hoàn thành' },
      {
        id: 'wk2',
        type: 'table',
        text: 'Bảng tiến độ',
        rows: [
          ['Hạng mục', 'Phụ trách', 'Trạng thái'],
          ['Chiến dịch Brand T11', 'Thảo Vy', 'Hoàn thành'],
          ['Tối ưu EkoDrive & Mail', 'Gia Huy', 'Đang chạy'],
        ],
      },
      { id: 'wk3', type: 'h2', text: '2. Điểm nghẽn & Đề xuất tuần tới' },
      { id: 'wk4', type: 'bullet', text: 'Cần xác nhận ngân sách Q4 từ Ban Điều hành.' },
    ],
  },
  {
    key: 'plan',
    label: 'Project Plan',
    subtitle: 'Kế hoạch triển khai & phân rã mốc',
    doc_type: 'wiki',
    location_space: 'wiki',
    folder: 'Dự án',
    title: 'Project Plan — Kế hoạch dự án',
    accent: '#7C3AED',
    blocks: [
      { id: 'pl1', type: 'h1', text: 'Bối cảnh & Mục tiêu' },
      { id: 'pl2', type: 'p', text: 'Mô tả phạm vi dự án, KPI đầu ra và tiêu chí nghiệm thu của Eko Tech Agency.' },
      { id: 'pl3', type: 'columns', text: '', columns: ['Mục tiêu kinh doanh\n• Tăng 30% hiệu suất phối hợp', 'Nguồn lực & Rủi ro\n• 5 nhân sự core · Mốc 4 tuần'] },
      { id: 'pl4', type: 'todo', text: 'Chốt kickoff & phân công nhiệm vụ từng bộ phận', checked: false },
    ],
  },
  {
    key: 'sop',
    label: 'Quy trình SOP (Wiki)',
    subtitle: 'Tài liệu chuẩn hóa quy trình nội bộ',
    doc_type: 'wiki',
    location_space: 'wiki',
    folder: 'SOP',
    title: 'SOP: Quy trình chuẩn vận hành',
    accent: '#D97706',
    blocks: [
      { id: 'sp1', type: 'h1', text: '1. Phạm vi áp dụng' },
      { id: 'sp2', type: 'p', text: 'Áp dụng cho toàn thể nhân sự và cộng tác viên chính thức.' },
      { id: 'sp3', type: 'toggle', text: 'Checklist bàn giao tài liệu chuẩn', open: true, childrenText: 'Kiểm tra đặt tên file, lưu bản gốc lên EkoDrive và gắn link trong EkoBase.' },
    ],
  },
];
