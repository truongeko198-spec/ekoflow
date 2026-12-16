---
trigger: always_on
---

# Quy Tắc Thiết Kế & Thương Hiệu EkoTech v3.0 (Chống Giao Diện AI)

Mọi thay đổi UI, icon, màu sắc và logo trong workspace `d:\ekoflow` phải tuân thủ đầy đủ skill `ekotech-craft-design`:

1. **Không dùng mô-típ AI**: Cấm thẻ icon nét mảnh nằm trong ô màu neon cầu vồng, cấm gradient tím-cyan-indigo, cấm dùng `Sparkles` hay biểu tượng robot trang trí, cấm nền đen tuyền `#000000`.
2. **Đúng bảng màu EkoTech v3.0 (60/30/10)**:
   - Nền & bề mặt (`60%`): `#FFFFFF`, Surface `#F5F8FE`, Ice Blue `#E7EDF7`.
   - Khung sâu (`30%`): Royal Navy `#0B1F5C` (Chế độ tối dùng thang Navy `#07143D` → `#162B63`).
   - Điểm nhấn (`10%`): Electric Blue `#0052FF` (Sáng) / `#407DFF` (Tối).
   - Chữ phụ: Slate `#5B6785`.
3. **Tương phản nghiêm ngặt**: Không đặt chữ màu `#0052FF` lên nền `#0B1F5C`. Trên nền Royal Navy chỉ dùng chữ `#FFFFFF` hoặc `#DBE7FF`.
4. **Logo chính thức**: Chỉ dùng các file `/brand/ekotech-*.svg` (logo ngang >= `120px`, Eko-Mark >= `16px`).
5. **Icon đồng bộ**: Dùng hệ icon hình học hai sắc độ tùy biến trong `client/src/components/icons/EkoAppIcons.tsx` (squircle bo góc `22.4%`, đường cắt góc chuẩn Eko-Mark) thay cho icon cầu vồng hàng loạt.
