# R27 — Docs & Sheets: một nguồn dữ liệu, cộng tác không mất chữ

Vai trò: đội code. Chỉ Docs + Sheets. Làm sau R26.

## Docs
1. **Hai nguồn sự thật.** Yjs (`collab_yjs_states`, ws.mjs ~37-58, 396-399) và `docs.blocks_json` (REST, DocEditorCanvas.tsx ~289) tách rời. Khôi phục phiên bản (index.mjs ~2431) và áp template (DocEditorCanvas ~577) chỉ đổi `blocks_json`, rồi bị Yjs cũ ghi đè lại.
   - Chọn Yjs làm nguồn chính.
   - Server dựng lại `blocks_json` từ Yjs (debounce 2s) để phục vụ tìm kiếm, xuất file và revision.
   - Restore/template: server reset Yjs doc trong một giao dịch, rồi broadcast cho phòng.
   - Client bỏ PATCH cả mảng blocks.
2. Lỗi 409 hiện ghi đè nháp của người đang gõ (DocEditorCanvas ~296-306); lỗi lưu khác bị nuốt mà vẫn báo "đã lưu". Sau khi sang Yjs thì bỏ cơ chế 409 cho nội dung. Trạng thái lưu phải phản ánh thật: Đang lưu / Đã lưu / Mất kết nối (kèm nút thử lại).
3. Bình luận theo đoạn chọn:
   - client gửi `block_id`, khoảng chữ (anchor) và `mentions`;
   - highlight đoạn đang có bình luận, có panel bình luận bên phải;
   - trả lời, đánh dấu đã giải quyết;
   - xử lý event WS `doc:comment`.
4. @mention người và doc trong editor, gõ `@` để mở popup gợi ý. Mention người thì gửi thông báo, bấm vào mở đúng doc và đúng đoạn.
5. Xuất DOCX (thư viện `docx`) và nhập DOCX (`mammoth`), giữ heading, list, bảng, ảnh.

## Sheets
1. Client chưa gửi `expected_version`, mỗi lần lưu lại PATCH nguyên blob `tabs` (SheetView.tsx ~358, 428; index.mjs ~3725), nên last-write-wins.
   - Giá trị ô đi qua Yjs (đã có).
   - REST chỉ lưu metadata của tab (tên, thứ tự, cột cố định, định dạng), có `expected_version`.
   - `flushSave` lỗi thì không được báo "đã lưu".
2. Engine công thức (client/src/utils/sheetFormula.ts):
   - thay parser regex bằng parser đệ quy (tokenizer + Pratt), hỗ trợ lồng hàm tuỳ ý;
   - bỏ giới hạn 26×60: cột AA.., tối thiểu 200 cột × 5000 dòng, render ảo hoá bằng `@tanstack/react-virtual` (đã có trong deps);
   - lỗi chuẩn: `#DIV/0!`, `#REF!`, `#NAME?`, `#VALUE!`, `#CIRCULAR!`; lỗi lan truyền đúng, không bị thay bằng 0;
   - locale VN: nhập `1,5` hiểu là 1.5; `1.234,56` hiểu là 1234.56 (cài đặt theo sheet: VN/US);
   - hàm: IF lồng, AND, OR, NOT, IFERROR, SUMIF(S), COUNTIF(S), AVERAGEIF, VLOOKUP, XLOOKUP, INDEX, MATCH, SUMPRODUCT, ROUND/ROUNDUP/ROUNDDOWN, CONCAT/TEXTJOIN, LEFT/RIGHT/MID/LEN/TRIM/UPPER/LOWER, TODAY/NOW/DATE/YEAR/MONTH/DAY/DATEDIF/EOMONTH/NETWORKDAYS;
   - tham chiếu chéo sheet `'Tên sheet'!A1:B5`.
3. Lịch sử phiên bản cho sheet: snapshot mỗi 10 phút khi có thay đổi, xem và khôi phục được.

## Nghiệm thu
- `server/test-r27-docs-sheets.mjs`:
  - restore revision xong, join lại phòng Yjs vẫn thấy bản đã restore;
  - comment có block_id và mention sinh thông báo;
  - xuất DOCX mở được;
  - PATCH sheet sai version thì 409.
- Test đơn vị cho engine công thức (`client/src/utils/sheetFormula.test.ts`, chạy bằng `node --test` hoặc vitest): ít nhất 60 ca, gồm lồng hàm, lỗi, vòng tham chiếu, locale VN, tham chiếu chéo sheet, cột AA.
- Kiểm tay 2 trình duyệt cùng sửa một doc và một sheet trong 2 phút: không mất chữ nào.
- Chạy lại test cũ (`test-p1-sheet-engine`, `test-p3-docs-pro`, `test-sheet-v2`…), `npm run build` sạch. Ghi "Kết quả".

## Kết quả
- **Phạm vi**: Đã hoàn thành đầy đủ cả **Phần A (Docs — mục 1–5)** và **Phần B (Sheets — mục 1–3)**.

### Phần A (Docs — mục 1–5)
  1. **Một nguồn sự thật duy nhất (Yjs CRDT)**:
     - Tạo `server/utils/docYjs.mjs` (`populateYdocFromBlocks`, `extractBlocksFromYdoc`, `ensureDocYjsMigrated`, `migrateAllLegacyDocsToYjs`, `projectYjsToDocRow`) và cập nhật `server/ws.mjs` để mọi phòng doc tự migrate doc cũ chưa có `collab_yjs_states` (giữ nguyên toàn bộ chữ cũ), debounce **2 giây** chiếu ngược Yjs sang `docs.blocks_json` + tạo snapshot revision định kỳ và gửi sự kiện `collab:saved` / `collab:ack`.
     - Tạo `resetDocYjsRoom` với `collab_yjs_states.reset_epoch`: khôi phục phiên bản (`POST /api/docs/:id/revisions/:revId/restore`), áp template (`POST /api/docs/:id/apply-template`) và nhập Word ghi đè (`POST /api/docs/:id/import/docx`) đều reset Yjs room trong transaction, tăng `reset_epoch`, broadcast `collab:reset` và từ chối mọi gói Yjs cũ mang epoch cũ.
     - Client (`client/src/hooks/useCollabRoom.ts`, `client/src/views/docs/DocEditorCanvas.tsx`) bỏ hoàn toàn việc REST PATCH cả mảng `blocks` từ editor; `flushSave()` chỉ lưu `title`.
  2. **Trạng thái lưu thực tế (không nuốt lỗi / bỏ 409 ghi đè nháp)**:
     - Bỏ luồng 409 ghi đè nháp trên nội dung doc và bỏ `.catch(() => {})` nuốt lỗi trong `DocEditorCanvas.tsx` & `DocsView.tsx`.
     - Thanh trạng thái hiển thị thật: **Đang lưu...** / **Đã lưu · vN** / **Mất kết nối** / **Lỗi lưu** kèm nút **Thử lại** (`retrySync()` + kết nối lại WebSocket).
  3. **Bình luận theo đoạn chọn**:
     - Thêm cột `anchor_text`, `anchor_start`, `anchor_end`, `parent_comment_id`, `mentions_json` vào `doc_comments` (`server/db.mjs`, `server/routes/knowledgePro.mjs`).
     - UI (`DocEditorCanvas.tsx`) bôi chọn chữ để ghim trích đoạn bình luận, highlight đoạn đang có bình luận mở, hỗ trợ panel bình luận bên phải với trả lời theo luồng (`parent_comment_id`), `@mention` đồng nghiệp, đánh dấu đã xong, xóa, và đồng bộ realtime qua sự kiện WS `doc:comment` / `doc:comment-deleted`.
  4. **@mention người và tài liệu trong editor**:
     - Gõ `@` trong block mở popup gợi ý **Thành viên** và **Tài liệu** (`doc-mention-popover`). Nhắc thành viên gọi `POST /api/docs/:id/mention` gửi thông báo (`target_tab: 'notes'`, `target_id: "${docId}#${blockId}"`); bấm vào thông báo (`App.tsx` -> `DocsView.tsx` -> `DocEditorCanvas.tsx`) tự mở đúng doc và cuộn tới đúng đoạn (`focusBlockId`). Mention tài liệu chèn chip bấm mở nhanh doc liên kết.
  5. **Xuất & nhập DOCX (`docx` + `mammoth`)**:
     - Cài `docx` và `mammoth` trong `server/`; tạo `server/utils/docDocx.mjs` và các route `GET /api/docs/:id/export/docx`, `POST /api/docs/import/docx`, `POST /api/docs/:id/import/docx` giữ heading (`h1`/`h2`/`h3`), danh sách (`bullet`/`number`/`todo`), bảng (`table`) và ảnh nhúng (`image`). Tích hợp nút **Xuất Word (.docx)** / **Nhập từ Word (.docx)** trên `DocEditorCanvas.tsx` và `DocsHubView.tsx`.
- **Test Phần A (`server/test-r27-docs-sheets.mjs` D1–D5)**: Pass **5/5** (`test-p3-docs-pro` 4/4, `test-r15` 9/9, `test-r13` 5/5).

### Phần B (Sheets — mục 1–3)
  1. **Tách Yjs cell data & REST metadata (`tabs_meta` + `expected_version`), không báo sai "Đã lưu"**:
     - Tạo `server/utils/sheetYjs.mjs` (`populateSheetYdoc`, `extractTabsFromSheetYdoc`, `mergeSheetMetadataOntoTabs`, `ensureSheetYjsMigrated`, `migrateAllLegacySheetsToYjs`, `projectYjsToSheetRow`, `maybeCreateSheetSnapshot`) và cập nhật `server/ws.mjs` + `server/index.mjs`:
       - Dữ liệu ô đi hoàn toàn qua Yjs room `sheet` (`yCells`) và server debounce **2 giây** chiếu sang `spreadsheets.tabs_json`; bảng tính cũ trong DB tự động migrate sang Yjs khi mở/khởi động server mà không mất ô.
       - `PATCH /api/sheets/:id` hỗ trợ `tabs_meta` (chỉ metadata tab: `id`, `name`, thứ tự, `colWidths`, `frozenRows`, `frozenCols`, `conditionalRules`, `comments` + `locale`) hợp nhất lên `cells` hiện có/Yjs và kiểm `expected_version` chặt chẽ (trả **409** kèm `current_version` + `latest` nếu lệch version). Giữ hỗ trợ `tabs` đầy đủ cho các API legacy & nhập CSV, kèm `resetSheetYjsRoom`.
       - Client (`client/src/views/SheetView.tsx`, `client/src/hooks/useCollabRoom.ts`, `client/src/api.ts`, `client/src/types.ts`): tách `commitTabCells` (Yjs-only) và `scheduleMetaSave`/`flushMetaSave` (`tabs_meta` + `expected_version`); khi lỗi không bao giờ đặt trạng thái `"Đã lưu"`, hiển thị thật **Đang lưu...** / **Đã lưu** / **Mất kết nối** / **Lỗi lưu** + nút **Thử lại**; khi 409 tự đồng bộ lại phiên bản mới nhất.
  2. **Engine công thức mới (`client/src/utils/sheetFormula.ts`) & Lưới ảo hoá 200×5000 (`SheetView.tsx`)**:
     - Viết lại bằng **Tokenizer + Pratt Recursive Descent Parser**, hỗ trợ lồng hàm tuỳ ý, ưu tiên toán tử (`^`, unary `+/-`, `%`, `*`/`/`, `+`/`-`, `&`, so sánh `=`, `<>`, `!=`, `<`, `<=`, `>`, `>=`) và độ rộng cột tới **200 cột (`A..GR`) × 5000 dòng**.
     - Lỗi chuẩn Excel (`#DIV/0!`, `#REF!`, `#NAME?`, `#VALUE!`, `#N/A`, `#CIRCULAR!`) lan truyền đúng qua mọi phép toán & hàm (không bao giờ bị thay bằng 0), bắt lỗi bằng `IFERROR`, short-circuit nhánh không chọn trong `IF`, và phát hiện vòng tham chiếu cả trong sheet lẫn chéo sheet.
     - **Locale VN / US (`locale: 'vi' | 'en'`)**: lưu theo từng bảng tính và có nút chuyển `VN` / `US` trên header `SheetView.tsx`; trong locale VN nhập `1,5` -> `1.5`, `1.234,56` -> `1234.56`, công thức dùng `,` thập phân hoặc `;` phân tách tham số đều hoạt động đúng mà vẫn giữ nguyên 100% các công thức legacy (`=ROUND(10/3, 2)`, bảng seeded `sheet-koc-q4`).
     - **Múi giờ Việt Nam (`Asia/Ho_Chi_Minh`, UTC+7)**: `TODAY()` và `NOW()` tính trực tiếp theo `UTC+7`.
     - **Đầy đủ hàm**: `IF`, `AND`, `OR`, `NOT`, `IFERROR`, `SUM`, `AVERAGE`/`AVG`, `MIN`, `MAX`, `COUNT`, `COUNTA`, `SUMIF`, `SUMIFS`, `COUNTIF`, `COUNTIFS`, `AVERAGEIF`, `VLOOKUP`, `XLOOKUP`, `INDEX`, `MATCH`, `SUMPRODUCT`, `ROUND`, `ROUNDUP`, `ROUNDDOWN`, `ABS`, `CONCAT`/`CONCATENATE`, `TEXTJOIN`, `LEFT`, `RIGHT`, `MID`, `LEN`, `TRIM`, `UPPER`, `LOWER`, `TODAY`, `NOW`, `DATE`, `YEAR`, `MONTH`, `DAY`, `DATEDIF`, `EOMONTH`, `NETWORKDAYS`.
     - **Tham chiếu chéo sheet**: `'Tên sheet'!A1:B5`, `Sheet2!B2`, không phân biệt hoa/thường tên sheet, lan truyền lỗi & vòng tham chiếu chéo sheet.
     - **Ảo hoá 200×5000 bằng `@tanstack/react-virtual`** trong `SheetView.tsx`: dùng `useVirtualizer` cả chiều dọc (5000 dòng) lẫn chiều ngang (200 cột) giữ cố định hàng/cột đóng băng (`frozenRows`, `frozenCols`), đồng thời tối ưu `findMatches`, `handleSortSelectedCol`, `handleAutoFitCol`, `exportCsv`, `chartPoints`, `colStats` chỉ duyệt các ô có dữ liệu thay vì 1.000.000 ô trống.
  3. **Lịch sử phiên bản Sheet (Snapshot mỗi 10 phút + xem & khôi phục)**:
     - Thêm bảng `sheet_snapshots` trong `server/db.mjs` + cột `locale` trong `spreadsheets`.
     - Server tự động chụp snapshot mỗi **10 phút** khi có thay đổi (từ Yjs projection hoặc REST PATCH), hỗ trợ `GET /api/sheets/:id/snapshots`, `POST /api/sheets/:id/snapshots` (lưu mốc thủ công) và `POST /api/sheets/:id/snapshots/:snapId/restore` (ghi đè DB + `resetSheetYjsRoom` phát `collab:reset` chặn Yjs cũ).
     - `SheetView.tsx`: nút **Lịch sử** mở drawer danh sách mốc phiên bản, nút **Lưu mốc ngay** và **Khôi phục**.
- **Lệnh & kết quả Test Đơn vị Công thức (`client/src/utils/sheetFormula.test.ts`)**:
  - Lệnh chạy: `node --test client/src/utils/sheetFormula.test.ts`
  - Kết quả: **66/66 PASSED, 0 FAILED** (phủ ưu tiên toán tử, lồng hàm 3+ tầng, lan truyền đủ 6 mã lỗi, vòng tham chiếu nội sheet & chéo sheet, locale `vi`/`en` (`1,5`, `1.234,56`), đủ danh sách hàm, `TODAY`/`NOW` giờ VN qua ranh giới 17:00 UTC, tham chiếu chéo sheet, cột `AA..GR` × 5000 dòng, và công thức seeded `sheet-koc-q4`).
- **Kết quả Test Server & Hồi quy**:
  - `node server/test-r27-docs-sheets.mjs`: **9/9 PASSED** (D1–D5 Docs + S1 PATCH sai `expected_version` trả 409, S2 metadata-only `tabs_meta` + `locale` không làm mất cell, S3 2 client Yjs sửa sheet đồng thời không mất dữ liệu & chiếu xuống DB, S4 auto-snapshot 10 phút + restore reset Yjs chặn epoch cũ).
  - `node server/test-p1-sheet-engine.mjs`: **4/4 PASSED** *(đã cập nhật dòng 51 từ kiểm biên `A60 -> #REF!` sang `A60 -> A61` và `A5000 -> #REF!` do mở rộng lưới từ 60 lên 5000 dòng)*.
  - `node server/test-sheet-v2.mjs`: **PASSED**.
  - `node server/test-r1-deep-upgrade.mjs`: **PASSED** *(đã cập nhật dòng 75–81 kỳ vọng lưới cũ 26×60 sang 200×5000: `COLS.length = 200`, `COLS[199] = 'GR'`, `ROWS = 5000`)*.
  - Toàn bộ bộ test server (`node server/test.mjs` + toàn bộ `server/test-*.mjs`): **51/51 PASSED, 0 FAILED**.
- **Build**:
  - `npm.cmd run build`: Exit code **0** (built cleanly, `tsc -b && vite build`).
  - `npm.cmd run build:ops`: Exit code **0** (built cleanly).
- **File đã sửa / tạo mới (cộng dồn Phần A + Phần B)**:
  - Server: `server/package.json`, `server/package-lock.json`, `server/db.mjs`, `server/utils/docYjs.mjs` (mới), `server/utils/docDocx.mjs` (mới), `server/utils/sheetYjs.mjs` (mới), `server/ws.mjs`, `server/routes/knowledgePro.mjs`, `server/index.mjs`, `server/test-r13-lark-engine.mjs`, `server/test-p1-sheet-engine.mjs`, `server/test-r1-deep-upgrade.mjs`, `server/test-r27-docs-sheets.mjs` (mới — D1–D5 & S1–S4).
  - Client: `client/src/store/useWorkspace.ts`, `client/src/hooks/useCollabRoom.ts`, `client/src/types.ts`, `client/src/api.ts`, `client/src/App.tsx`, `client/src/utils/sheetFormula.ts`, `client/src/utils/sheetFormula.test.ts` (mới — 66 ca), `client/src/views/DocsView.tsx`, `client/src/views/docs/DocsHubView.tsx`, `client/src/views/docs/DocEditorCanvas.tsx`, `client/src/views/SheetView.tsx`.
- **Chưa làm / Ghi chú**:
  - Kiểm thử bấm tay 2 trình duyệt đồng thời trên giao diện người dùng (2 phút) do người dùng/CEO nghiệm thu trực tiếp trên trình duyệt; mọi kịch bản Yjs đồng thời, xung đột 409, công thức, và khôi phục snapshot đã được kiểm tự động đầy đủ ở tầng API/WS/unit test.


