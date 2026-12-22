# Kế hoạch mở rộng EkoFlow

Tài liệu này mô tả giới hạn của kiến trúc hiện tại và các bước mở rộng theo số người dùng, ưu tiên chi phí thấp.

## Kiến trúc hiện tại

- Một tiến trình Node.js (Express + WebSocket) phục vụ API, WebSocket và tệp tĩnh của client.
- SQLite một tệp (`node:sqlite`, WAL, `synchronous=NORMAL`, `busy_timeout=5000`) chứa dữ liệu của mọi tổ chức, tách theo `org_id`.
- EkoDrive lưu tệp theo khối 2 MB, đánh địa chỉ theo nội dung, trên đĩa cục bộ dưới `EKOFLOW_DATA_ROOT`.
- Trạng thái trong bộ nhớ: danh sách kết nối WebSocket, giới hạn tần suất, bộ đếm sai mật khẩu chia sẻ, các tác vụ định kỳ (`setInterval`).
- Gọi video: WebRTC ngang hàng cho nhóm nhỏ, LiveKit tùy chọn cho phòng lớn; TURN cấu hình trong trang quản trị.

## Giới hạn ước tính

| Thành phần | Giới hạn thực tế | Dấu hiệu chạm trần |
| --- | --- | --- |
| SQLite | Ghi tuần tự, khoảng vài trăm lượt ghi mỗi giây trên SSD | `SQLITE_BUSY`, API ghi chậm trên 200 ms |
| Một tiến trình Node | Một nhân CPU; khoảng 2.000–5.000 kết nối WebSocket đồng thời tùy lưu lượng tin | Độ trễ vòng sự kiện trên 100 ms |
| Đĩa cục bộ | Dung lượng một máy; sao lưu chỉ là bản chụp | Đĩa trên 80% |
| Trạng thái trong bộ nhớ | Không chia sẻ giữa nhiều tiến trình | Chỉ xuất hiện khi chạy từ 2 tiến trình |

Với cấu hình hiện tại, một máy 2 vCPU, 4 GB RAM, SSD phục vụ tốt khoảng 300–800 người dùng hoạt động đồng thời (vài nghìn tài khoản).

## Giai đoạn 1: một máy, tối ưu (đến khoảng 1.000 người dùng đồng thời)

Chi phí: giữ nguyên một VPS.

1. Theo dõi: xuất số liệu độ trễ vòng sự kiện, thời gian truy vấn chậm, số kết nối WebSocket, dung lượng đĩa ra `/api/health/ready` (chỉ cho quản trị nền tảng) và cảnh báo qua `monitor-host.sh`.
   - Đã xong: `/api/health/ready` có mục `runtime` cho quản trị nền tảng; `monitor-host.sh` đọc bằng `EKOFLOW_MONITOR_TOKEN` và cảnh báo theo ngưỡng.
2. Danh sách lớn luôn phân trang: tin nhắn, việc đã xong, phê duyệt và EkoDrive đã phân trang; tiếp tục với nhật ký kiểm toán, thư và EkoBase.
   - Đã xong: nhật ký kiểm toán phân trang theo con trỏ (`created_at`, `id`) qua `/api/admin/audit-logs/page`, trang quản trị có nút Xem thêm, tải CSV lấy đủ toàn bộ; thư và bản ghi EkoBase còn lọc, đếm và tính công thức trên toàn bộ dữ liệu nên cần chuyển lọc xuống SQL trước khi phân trang.
3. Chạy `PRAGMA optimize` định kỳ và rà chỉ mục cho các truy vấn chậm nhất mỗi tháng.
   - Đã xong: chạy `PRAGMA optimize=0x10002` khi khởi động và `PRAGMA optimize` mỗi 6 giờ; danh sách truy vấn chậm xem trong `runtime.slow_queries`.
4. Sao lưu: bản chụp SQLite bằng `VACUUM INTO` mỗi giờ, đẩy lên lưu trữ đối tượng giá rẻ (Cloudflare R2 hoặc Backblaze B2) kèm thư mục khối EkoDrive.
5. Tác vụ nặng (nhập Excel lớn, tạo ảnh thu nhỏ, gửi thư hàng loạt) chuyển sang `worker_threads` để không chặn vòng sự kiện.
   - Đã xong: nhập Excel chạy trên nhóm `worker_threads` (tối đa 2 luồng, hàng đợi giới hạn, hết giờ thì khởi động lại luồng); ảnh thu nhỏ do ứng dụng tạo sẵn khi tải lên nên máy chủ không phải xử lý; gửi thư hàng loạt chưa làm.

## Giai đoạn 2: tách tệp và gọi video (đến khoảng 3.000 người dùng đồng thời)

Chi phí thêm: lưu trữ đối tượng theo dung lượng dùng; TURN/LiveKit tự chạy trên một VPS nhỏ.

1. Lớp lưu trữ khối EkoDrive có hai bộ điều hợp: đĩa cục bộ và S3 (R2/B2/MinIO). Khối đã có mã băm nên chuyển dữ liệu không cần đổi lược đồ.
2. Tải xuống tệp lớn bằng URL ký ngắn hạn từ lưu trữ đối tượng, không đi qua Node.
3. TURN (coturn) và LiveKit chạy trên máy riêng để lưu lượng media không chiếm băng thông máy ứng dụng.
4. CDN (Cloudflare) phục vụ tệp tĩnh của client.

## Giai đoạn 3: nhiều tiến trình ứng dụng (trên 3.000 người dùng đồng thời)

Chi phí thêm: một máy cơ sở dữ liệu và một Redis nhỏ.

1. Chuyển SQLite sang PostgreSQL. Lớp truy cập dữ liệu hiện gọi `db.prepare(...).get/all/run` đồng bộ; bước chuẩn bị là gom các truy vấn vào module theo miền (tasks, chat, cloud, mail) để đổi sang trình điều khiển bất đồng bộ theo từng miền, chạy song song hai CSDL trong giai đoạn chuyển.
2. Redis dùng cho: phát sự kiện WebSocket giữa các tiến trình (pub/sub), giới hạn tần suất, bộ đếm sai mật khẩu, khóa tác vụ định kỳ để chỉ một tiến trình chạy.
3. Bộ cân bằng tải với sticky session cho WebSocket; API không trạng thái.
4. Tác vụ định kỳ chạy trong một tiến trình worker riêng.

## Phương án cho khách hàng lớn

Tổ chức lớn hoặc cần tách dữ liệu riêng chạy một bản EkoFlow độc lập (một tổ chức một máy và một CSDL) bằng `deploy/docker-compose.yml`. Cách này dùng ngay được với kiến trúc hiện tại, cô lập dữ liệu tốt nhất và tính phí theo máy.

## Thứ tự ưu tiên đề xuất

1. Giai đoạn 1 mục 1, 4 (theo dõi và sao lưu ra ngoài máy) trước khi có khách hàng trả phí.
2. Giai đoạn 1 mục 5 và Giai đoạn 2 mục 1–2 khi tổng dung lượng EkoDrive vượt khoảng 70% đĩa.
3. Giai đoạn 3 chỉ khi số liệu theo dõi cho thấy một máy không còn đủ.
