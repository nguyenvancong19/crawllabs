# Kiểm tra kết nối GitHub của Crawl-Lab

Bài kiểm tra xác minh Codex có thể tạo commit cục bộ, đẩy nhánh lên
`nguyenvancong19/crawllabs` và mở Pull Request dạng Draft bằng GitHub CLI.

1. Kiểm tra đăng nhập bằng `gh auth status` và chạy `git fetch origin`.
2. Tạo nhánh `codex/verify-github-push` từ `origin/main` và chỉ commit tài liệu này.
3. Push nhánh lên `origin` và đối chiếu SHA của commit với SHA trên GitHub.
4. Kiểm tra Pull Request có trạng thái Draft, đích là `main` và chỉ thêm tài liệu này.

Giữ nguyên nhánh `main` và để Pull Request ở trạng thái chưa hợp nhất.
