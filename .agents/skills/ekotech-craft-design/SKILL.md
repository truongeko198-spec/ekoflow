---
name: ekotech-craft-design
description: >-
  Anti-AI enterprise UI craft, bespoke geometric SVG iconography, and official EkoTech Brand
  Guideline v3.0 design rules. Always load when designing or modifying UI, icons, layouts, or
  brand assets.
---

# EkoTech Craft Design & Anti-AI UI System (v3.0)

Bắt buộc tuân thủ khi thiết kế giao diện, biểu tượng, bố cục hoặc tài sản thương hiệu trong **EkoFlow / EkoTech**.

## 1. Quy tắc Chống Giao Diện AI Rập Khuôn (Anti-AI Craft Rules)

Tuyệt đối **KHÔNG** dùng các mô-típ giao diện "AI mặc định":
- **Cấm ô màu cầu vồng + icon nét mảnh**: Không đặt icon nét mảnh (`lucide-react`) vào các ô vuông màu neon cầu vồng (`#7C3AED`, `#0EA5E9`, `#D97706`, `#E11D48`, `#EA580C`) hay dải gradient tím-cyan-indigo.
- **Cấm biểu tượng AI sáo rỗng**: Không dùng `Sparkles`, ngôi sao lấp lánh hay robot khuôn mẫu làm chi tiết trang trí UI.
- **Cấm nền đen tuyền (`#000000`)**: Chế độ Tối và phòng họp Video phải dùng thang **Royal Navy** sâu có sắc độ (`#07143D`, `#091638`, `#0B1940`, `#112354`, `#162B63`).
- **Biểu tượng hình học thiết kế riêng (Bespoke SVG)**: Thanh điều hướng và thẻ ứng dụng dùng hệ icon vector hai sắc độ / hình học đặt trong [`EkoAppIcons.tsx`](d:/ekoflow/client/src/components/icons/EkoAppIcons.tsx), kế thừa DNA hình học của Eko-Mark: bo góc squircle `22.4%` (`rx="8"` trên khung `36×36`), đường cắt góc `25.25°`, `36.87°` (tỷ lệ `3:4`), `45°`.

## 2. Hệ Màu Chuẩn EkoTech Brand Guideline v3.0 (60 / 30 / 10)

| Vai trò | Tên màu | HEX | Ghi chú |
|---|---|---|---|
| **60% Nền chính** | Pure White & Surface | `#FFFFFF` / `#F5F8FE` | Kèm Ice Blue `#E7EDF7` cho hover / viền nhấn nhẹ |
| **30% Khung sâu** | Royal Navy | `#0B1F5C` | Sidebar chính, header phòng họp, thẻ định vị |
| **10% Điểm nhấn** | Electric Blue | `#0052FF` | Nút hành động chính, chỉ báo đang chọn (`#407DFF` trong nền tối) |
| **Chữ phụ** | Slate | `#5B6785` | Mô tả, metadata, nhãn phụ |

### Thang màu xanh chuẩn (50–900)
`50: #F0F5FF` · `100: #DBE7FF` · `200: #B2CBFF` · `300: #80A8FF` · `400: #407DFF` · `500: #0052FF` · `600: #0345D6` · `700: #0638AE` · `800: #082C85` · `900: #0B1F5C`.

### Quy tắc tương phản bắt buộc
- Electric Blue `#0052FF` trên Royal Navy `#0B1F5C` chỉ đạt tỷ lệ `2.68:1` → **CHỈ dùng cho đồ họa**, **TUYỆT ĐỐI KHÔNG** dùng làm màu chữ trên nền Royal Navy.
- Chữ trên nền Royal Navy `#0B1F5C` phải dùng `#FFFFFF`, `#F5F8FE` hoặc `#DBE7FF` (độ tương phản `>= 4.5:1`).

## 3. Quy chuẩn Logo & Tài sản Thương hiệu

- Luôn sử dụng file vector chính thức tại `/brand/ekotech-*.svg` (sao chép từ bộ chuẩn v3.0), không bao giờ tự gõ lại chữ wordmark hoặc vẽ lại Eko-Mark bằng tay.
- Kích thước tối thiểu trên màn hình:
  - Logo ngang (`ekotech-logo-horizontal-*.svg`): rộng tối thiểu `120px`.
  - Eko-Mark (`ekotech-mark-*.svg`): cao/rộng tối thiểu `16px`.
- Vùng an toàn tối thiểu `1x` mỗi cạnh; mỗi bề mặt dùng tối đa 1 họa tiết `Flight Loop`.
- Phối màu logo hợp lệ: Xanh trên Trắng/Surface (`duo` hoặc `blue`), Trắng trên Royal Navy/Electric Blue (`white`), Navy đơn sắc (`navy`).

## 4. Hệ Chữ (Typography) & Nhịp Bố Cục

- **Chữ chính**: `"Be Vietnam Pro"` (Regular `400` – ExtraBold `800`) cho tiêu đề và nội dung tiếng Việt.
- **Số liệu / Thời lượng / Mã phòng / Bảng**: `"Inter"` với `font-variant-numeric: tabular-nums` (`.font-num`). Không dùng Lexend làm font nội dung.
- **Căn lề**: Căn trái mặc định cho văn bản và danh sách, không căn giữa tràn lan.
- **Chuyển động**: Mượt, chính xác theo vật lý lò xo nhẹ (`EKO_SPRING`), tôn trọng `prefers-reduced-motion: reduce`.
