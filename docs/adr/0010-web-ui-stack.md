# 0010 — Stack web UI và mức tận dụng crawl-lab

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-05

## Bối cảnh
UI của crawl-lab là starter OpenAI "Sites" có lớp Vite SPA chạy được. Tuy nhiên:
- UI là một component 3.041 dòng, không router, poll API;
- CSS tự viết có màu không đạt WCAG AA;
- endpoint UI gọi không khớp API trong SAD.

Hệ thống mới cần router, cache dữ liệu, SSE, phân quyền, và các màn hình mới (việc chờ người, cấu hình, profile trình duyệt…).

## Quyết định
- **Vite SPA** + React 19 + TypeScript strict, TanStack Router (file-based, state lọc trên URL) + TanStack Query/Table, `openapi-fetch` với type sinh từ `openapi.json`, MSW cho mock, Tailwind v4 + shadcn.
- Chỉ tận dụng từ crawl-lab: bộ `components/ui` (shadcn, MIT), `cn`, `use-mobile`, nhận diện màu (sidebar navy, primary teal, nền xám xanh), pattern hình ảnh. Viết lại toàn bộ logic và CSS.
- Phục vụ bằng Caddy `file_server`. Không dùng Next.js: không cần SSR cho công cụ nội bộ sau đăng nhập, và bỏ được một runtime Node trên server.

## Phương án đã cân nhắc
- Giữ nguyên `page.tsx` và vá dần: nợ kỹ thuật quá lớn, không có router và data layer.
- Next.js App Router: thêm runtime/SSR không cần thiết; scaffolding Sites/Cloudflare của crawl-lab đang hỏng.

## Hệ quả
- (+) UI và API được ràng buộc bằng `openapi.json` (CI `openapi-check`). Làm UI song song với backend được nhờ MSW.
- (−) Phải dựng lại phần lớn màn hình.
