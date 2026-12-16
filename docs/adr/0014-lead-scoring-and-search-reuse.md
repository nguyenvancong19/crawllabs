# 0014 — Chấm điểm đầu mối (nhóm A–D) và dùng lại kết quả tìm kiếm

**Trạng thái:** Chấp nhận · **Ngày:** 2026-10-23 · **Bổ sung:** [0008](0008-config-versioning.md) (cấu hình có version)

## Bối cảnh
- Bên A điều chỉnh mục tiêu ngày 23/10/2026. Hệ thống cần tìm nhà cung cấp mỹ phẩm quốc tế có dấu hiệu bán buôn lớn, rồi tìm liên hệ để Bên A tự trao đổi.
- Giá, MOQ, tồn kho, chứng từ, pháp nhân và số năm không được là điều kiện loại.
- Cách chấm cũ (PL01 §7) dành 60/100 điểm cho pháp nhân, đối chiếu, số năm và địa chỉ. Ngưỡng Shortlist là 40. Nhà cung cấp lớn nhưng ít công khai thông tin gần như không vào được Shortlist (run 9–12: 1–3 nhà cung cấp trong khu vực).
- Mỗi run trả DataForSEO lại cho những truy vấn đã tìm ở run trước. `query_log` chỉ duy nhất trong một run.

## Quyết định

### 1. Chấm điểm đầu mối là `scoring` schema_ver `"2"`

Hai chỉ số riêng:
- **Điểm tiềm năng** (0–100): mô hình kinh doanh, danh mục thương hiệu, kênh B2B, kho/quy mô, nhập khẩu, lịch sử.
  - Mỗi tiêu chí là một danh sách tín hiệu DSL; tiêu chí lấy mức `s` cao nhất trong các tín hiệu khớp.
  - Thiếu tín hiệu cho tiêu chí đó 0 điểm, ghi rõ "không có nghĩa là không có".
- **Độ đầy đủ liên hệ** (0–100): chỉ tính kênh **của chính công ty**.

Nhóm:
- **A**: tiềm năng ≥ `groups.high_potential`, có kênh trực tiếp.
- **B**: tiềm năng cao nhưng chưa có kênh. Trạng thái "Cần tìm liên hệ".
- **C**: có liên hệ, tiềm năng thấp. Trạng thái "Cần xác minh".
- **D**: OEM/ODM thuần, vận hành TMĐT không bán hàng, chủ thương hiệu, không liên quan, hoặc cờ nghiêm trọng.
- Tiềm năng thấp và chưa có liên hệ: không nhóm ("Chưa đủ dấu hiệu"). **Không** xếp D.

Shortlist xếp A → B → C, rồi theo điểm tiềm năng, rồi theo độ đầy đủ liên hệ. Supplier chắc chắn ở ngoài khu vực vẫn bị tách ra.

### 2. Nhiều nhãn kinh doanh
`classify.tags` (DSL): mọi luật khớp đều thêm nhãn, ví dụ bán buôn, nhiều thương hiệu, thương mại nhập khẩu, bán lẻ, dropshipping, OEM/ODM. Nhãn chính `supplier_type` giữ nguyên. Bán lẻ không còn bị loại khỏi Shortlist.

### 3. Điểm liên hệ (`core/contacts.ts`)
Mỗi SĐT, WeChat, email, người liên hệ, website, gian hàng, Douyin, Xiaohongshu và địa chỉ được ghi kèm:

- **Thuộc về ai:**
  - công ty: số trên site, gian hàng hoặc tài khoản của chính họ, hoặc trong hồ sơ đăng ký;
  - ban tổ chức: trang triển lãm hoặc câu trích có 主办 / 组委会;
  - nền tảng: trang nền tảng có câu trích 客服 / 平台;
  - dùng chung: số xuất hiện ở nhiều nhà cung cấp.
- **Mức tin cậy nguồn:** đã xác minh (đăng ký hoặc ≥ 2 nguồn độc lập) hoặc tự công bố.
- **Độ tin cậy** và mọi nguồn có ngày thu thập.

Không đoán: số nghi ngờ vẫn hiện, kèm câu trích để người kiểm tra. Excel có sheet "Liên hệ", mỗi dòng một kênh.

### 4. Thiếu dữ liệu không phải dấu hiệu xấu
- Xuống `note`: `NO_LEGAL_ENTITY` (trước là critical), `YOUNG_COMPANY`, `SOCIAL_ONLY`, `SCOPE_NO_COSMETICS`.
- Thành mức mới `check` (cần kiểm tra, không trừ điểm, hiện đủ giá trị): `PHONE_CONFLICT`, `ADDRESS_CONFLICT`.
- Khi chưa có API tra cứu đăng ký: để trống, không tra, không trừ điểm.

### 5. Dùng lại kết quả SERP (`serp_cache`)
- **Khóa:** nguồn, location, ngôn ngữ, độ sâu và đúng từ khóa đã gửi (kể cả hậu tố vòng và `site:`).
- **Khi nào dùng:** câu trả lời trong `sources.reuse.serp_days` ngày (YAML: 14). Mỗi run có thể chọn riêng (`reuse_days`, 0 = luôn tìm mới).
- **Ngân sách:** cache hit không giữ chỗ ngân sách và không qua giới hạn tốc độ. `query_log.checkpoint` ghi `serp_cache_id`, ngày gốc và chi phí ước tính đã tránh. UI hiện "dùng lại N truy vấn · tiết kiệm ~$x".
- **Trường hợp không dùng cache:** truy vấn đã gửi DataForSEO (có `task_id` hoặc đang `submitting`) luôn được đối soát với DataForSEO, không lấy từ cache.

## Hệ quả
- **Run cũ không đổi.** Run ghim scoring v1 được chấm như trước. `SupplierResult` không thêm trường nào, nên hash snapshot không đổi. Test v1 chạy với bản sao cấu hình cũ (`packages/core/test/legacy/`).
- **Không đổi schema trích xuất LLM.** Cache LLM giữ nguyên. Tín hiệu mới (tài khoản Douyin/Xiaohongshu) lấy bằng luật.
- **Xem trước khi áp dụng.** `make admin ARGS="run rescore <file.xlsx> <runId…>"` chấm lại run cũ trong bộ nhớ, so sánh với snapshot hiện có và không lưu gì. Dùng để chốt `high_potential`.
- **Chưa làm (bước 1.7b):** dùng lại trang đã tải giữa các run. Cần đọc lại HTML từ blob và phân tích lại theo keywords của run mới. Không tiết kiệm tiền trực tiếp, để sau.
- **Hạn chế đã biết:** khi ngân sách SERP đã hết, các truy vấn chưa gửi bị bỏ qua cả khi cache có câu trả lời.
