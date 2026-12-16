# 01 — Tổng quan

## 1.1 Mục tiêu

Hệ thống tìm kiếm, sàng lọc và đánh giá nhà cung cấp (supplier) mỹ phẩm tại Trung Quốc theo **Brand + City + Supplier Type + tiêu chí**. Đầu ra là Longlist/Shortlist có điểm, trạng thái xác minh, cờ rủi ro. Mọi thông tin truy vết được về URL nguồn, câu trích nguyên văn và ảnh chụp bằng chứng (HĐ 1.1, 1.2).

## 1.2 Phạm vi

| Trong phạm vi | Ngoài phạm vi |
|---|---|
| Quy trình đầy đủ HĐ 1.2 | Bypass CAPTCHA/OTP/anti-bot (HĐ 9.4) |
| Nguồn: Baidu, Bing CN (SERP API); website DN; 1688 (bán tự động); tra cứu DN (người nhập); lead RED/Douyin/WeChat (nhập tay); AMap (nếu có tài khoản) | Tự động hóa RED/Douyin/WeChat (Phase 2) |
| Backend API-first phục vụ web UI | Tích hợp API trả phí Qichacha/Tianyancha |
| Cấu hình có version: từ khóa, trọng số, luật, cột | Liên hệ, đàm phán, xác minh pháp lý supplier |
| Vận hành 24/7 trên hạ tầng Bên A | Baidu Maps |

> Web UI do Snailsoft làm thêm, không thuộc phạm vi MVP theo HĐ 1.4. Tài liệu này chỉ đặc tả phía backend và hợp đồng API cho UI. n8n được giữ cho lớp thông báo/tích hợp để đáp ứng hạng mục bàn giao HĐ 5.1.

## 1.3 Thuật ngữ

| Thuật ngữ | Định nghĩa |
|---|---|
| **Run** | Một lần chạy với một bộ đầu vào (brand, city, supplier type, tiêu chí) và một bộ cấu hình đã ghim version |
| **Wave** | Một đợt xử lý trong run: keyword → discovery → fetch → extract → recompute → finalize |
| **Query** | Một truy vấn cụ thể gửi tới một nguồn |
| **Raw hit** | Một URL/shop/tài khoản ứng viên trả về từ nguồn |
| **Evidence** | Bản lưu trang tại thời điểm thu thập (HTML, text, ảnh chụp), định danh bằng sha256 |
| **Claim** | Một dữ kiện (tên, SĐT, địa chỉ, USCC, brand…) kèm evidence, câu trích, nhóm nguồn và ngày thu thập. Là trung tâm của mô hình dữ liệu |
| **Source group** | Nhóm nguồn độc lập. Các trang cùng gốc (cùng website công ty, trang rao vặt sao chép nhau) chỉ tính là 01 nhóm |
| **Supplier** | Bản ghi gộp từ nhiều claim sau loại trùng |
| **Snapshot** | Kết quả một lần tính lại (dedup → score) của run, đánh số tăng dần |
| **Supplier mới** | Supplier không khớp danh sách đối chiếu Bên A cung cấp (HĐ 4.2) |
| **Loại trùng** | Gộp bản ghi trùng USCC, hoặc trùng SĐT, hoặc trùng domain, hoặc tên pháp nhân + địa chỉ gần giống (HĐ 4.2) |
| **Đã đối chiếu** | Giá trị khớp từ ≥ 02 nhóm nguồn độc lập (HĐ 4.2) |
| **USCC** | 统一社会信用代码 — mã tín dụng doanh nghiệp 18 ký tự, có số kiểm tra |
| **Human task** | Việc cần người thao tác: đăng nhập 1688, giải CAPTCHA, tra cứu doanh nghiệp |
| **Egress** | Điểm đi ra Internet của request crawl (VPS SG, VPS HK, proxy) |

## 1.4 Ràng buộc

| Mã | Ràng buộc | Nguồn |
|---|---|---|
| C1 | Không vượt CAPTCHA/OTP/anti-bot bằng kỹ thuật; chỉ thu thập thông tin công khai | HĐ 9.4 |
| C2 | Cùng dữ liệu cho cùng kết quả; điểm nào cũng có giải thích | PL01 nguyên tắc chung |
| C3 | Đổi brand/city/type/từ khóa/trọng số/cột/trường output không sửa code | HĐ 12.2, PL01 §8, PL03 #8 #14 |
| C4 | Toàn bộ tài khoản, hạ tầng đứng tên Bên A; không module cốt lõi nào phụ thuộc Bên B | HĐ 5.2, 6.1 |
| C5 | Dịch vụ trả phí mới hoặc vượt ngân sách phải được Bên A duyệt | HĐ 6.4 |
| C6 | Có log discovery cho mọi truy vấn, theo nguồn, kèm trạng thái và lý do | HĐ 4.5, PL01 §11 |
| C7 | Thêm nguồn mới không phải sửa lõi, DB hay định dạng Excel | HĐ 12.3, PL01 §10 |

## 1.5 Giả định

| Mã | Giả định | Kiểm chứng |
|---|---|---|
| A1 | Tải: 10–30 run/tháng, mỗi run ~30 truy vấn × 2–4 nguồn tự động, vài trăm đến vài nghìn trang | Theo PL02; đo lại ở spike |
| A2 | "Chạy 24/7" = hệ thống luôn sẵn sàng, tự phục hồi, chạy lịch định kỳ, giữ phiên 1688. Không phải crawl liên tục throughput cao | Đã thống nhất nội bộ |
| A3 | Tài nguyên VPS được tăng khi cần (không bị giới hạn ở 2 vCPU/4 GB) | Đã thống nhất nội bộ; chi phí vẫn cần Bên A duyệt theo C5 |
| A4 | Phần lớn website DN TQ truy cập được từ Singapore. Nếu không, thêm egress HK | **[SPIKE]** |
| A5 | DataForSEO cung cấp được SERP Baidu và Bing đủ chất lượng | **[SPIKE]** |
