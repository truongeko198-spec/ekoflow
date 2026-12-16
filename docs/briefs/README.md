# Lộ trình hoàn thiện EkoFlow (R21 → R33)

Thứ tự giao từ R30: R30A → R33A → R33B → R31 (chỉ Lượt A) → R32 (bản gọn) → R30B/C → phát hành bản thử nghiệm.

Nguồn: 3 đợt soát code (Chat/Lịch/Mail, Tasks/Phê duyệt/Chấm công, Docs/Sheet/Base/khung app) và đối chiếu trực tiếp với app Lark trên máy.

| Round | Nội dung | Vì sao làm ở thứ tự này |
|---|---|---|
| R21 | Lỗ đăng nhập, rò dữ liệu giữa org (Drive, Docs, Sheets, Base, Search, broadcast) | Lỗi nghiêm trọng nhất: đăng nhập không cần mật khẩu, lộ file của org khác |
| R22 | Khoá phân quyền từng route (Lịch, Mail, Chat, Họp, Tasks, OKR, Duyệt, Chấm công, Admin) | Sửa xong nền quyền thì các round sau mới xây lên trên |
| R23 | Messenger & cuộc gọi: unread, read, broadcast, hẹn giờ, tìm kiếm FTS | Module dùng nhiều nhất |
| R24 | Phê duyệt: một engine, ký song song, SLA, thu hồi, add-sign | Đang có 2 đường duyệt, đường cũ cho nhảy cóc bước |
| R25 | Chấm công: ca qua đêm, quên check-out, bảng công đúng | Ảnh hưởng tiền lương |
| R26 | Công việc (phần còn lại sau R20) & OKR | Nối tiếp R20 |
| R27 | Docs & Sheets: Yjs là nguồn chính, engine công thức mới | Đang mất chữ khi nhiều người sửa |
| R28 | Lịch (RRULE, múi giờ, mời, phòng) & Mail (nhãn, rule, undo send) | |
| R29 | Desktop (khay, thông báo OS, deep link), trung tâm thông báo, tìm kiếm toàn cục, Drive, Base → build 3.1.0 | Round đóng gói |
| R30A | Hạ tầng đa ngôn ngữ vi/en/zh + khung app + 15 màn lớn | Làm trước để R31/R32 viết chuỗi mới bằng `t()` ngay |
| R33 | Máy chủ thử nghiệm của EkoTech (PC sau Cloudflare Tunnel), đăng ký OTP + Google dùng chung, sửa lỗ tự vào org-ekotech, quota Free 5 GB, backup ra ngoài, theo dõi, Ops gọn, bản cài Windows/PWA/Android | Chưa có khách và doanh thu: ra bản thử nghiệm chi phí gần 0. P2P hoãn (`sau-nay-p2p-khong-may-chu.md`) |
| R31 | Gọi/video/họp dùng thật: TURN, tự nối lại, cuộc gọi nhỡ, thiết bị, chia sẻ màn hình, SFU, khách ngoài, biên bản AI | Kiểm tra lại thì thấy chỉ có STUN, tối đa 5 người, không tự nối lại |
| R32 | Trung tâm cấu hình + trang chẩn đoán, quên mật khẩu, backup thật, AI trung thực, HTTPS/triển khai | Nhiều cấu hình chỉ nằm trong env, admin reset về 123456 |
| R30B/C | Dịch phần client còn lại, lỗi server có mã, thông báo theo ngôn ngữ người nhận, desktop | Quét cuối, gồm cả chuỗi mới của R31/R32 |

## Quy trình mỗi round (bắt buộc)
1. Đọc kỹ brief, mở đúng file và dòng được nêu. Số dòng là xấp xỉ, nên tìm theo tên hàm hoặc route.
2. Chỉ sửa trong phạm vi round. Thấy lỗi ngoài phạm vi thì ghi vào mục "Kết quả > Ngoài phạm vi", không tự sửa.
3. Không dùng `.catch(() => {})` để nuốt lỗi. Mọi thao tác người dùng phải có trạng thái loading, thành công và lỗi (toast tiếng Việt).
4. Ngày giờ: lưu UTC ISO, hiển thị và tính theo Asia/Ho_Chi_Minh. Cấm `toISOString().slice(0,10)` để lấy "hôm nay".
5. Viết test `server/test-rNN-*.mjs` theo khuôn test-r19 (server và DB tạm), chạy pass. Chạy lại toàn bộ test cũ, chạy `npm run build`.
6. Điền mục "Kết quả" trong file brief: đã làm gì, file nào, test pass bao nhiêu, còn gì chưa làm và vì sao. Không báo "xong" khi test chưa chạy.
