# 0008 — Cấu hình có version trong DB, YAML là định dạng trao đổi

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-01

## Bối cảnh
HĐ yêu cầu đổi từ khóa, trọng số, luật, cột không cần sửa code (PL03 #8 #14), và có 2 vòng hiệu chỉnh. Web UI cần sửa cấu hình. Kết quả mỗi run phải truy được về cấu hình đã dùng (log PL01 §11: phiên bản file cấu hình).

## Quyết định
- `config_version` bất biến theo từng `kind`, validate bằng schema zod, có `sha256`. Mỗi kind có một version active.
- Run ghim id version. Recompute nhận override.
- YAML là định dạng nhập/xuất: seed lúc cài đặt và `make config-export` để commit Git khi bàn giao.

## Phương án đã cân nhắc
- Chỉ file YAML trong Git (drawio v1): sửa phải có quyền máy chủ; UI không sửa được; dễ lệch giữa file và run.
- Bảng cấu hình dạng cột trong DB: mỗi lần thêm tham số phải migration.

## Hệ quả
- (+) Tái lập hoàn toàn. So sánh diff giữa version. UI dựng form từ JSON Schema.
- (−) Hai nơi (DB và Git) phải đồng bộ bằng lệnh export/import có kỷ luật.
