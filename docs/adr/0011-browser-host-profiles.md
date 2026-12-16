# 0011 — Browser host agent và profile trình duyệt

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-05

## Bối cảnh
1688 cần trình duyệt đã đăng nhập và người xử lý khi gặp đăng nhập/CAPTCHA. Muốn:
- dùng nhiều tài khoản do Bên A cấp, chạy song song để chịu lỗi tốt hơn;
- dùng được proxy đã duyệt, nhiều node (SG/HK);
- người xử lý chỉ thấy đúng màn hình của tài khoản cần xử lý.

Repo `snailprofile` (nội bộ) có mô hình quản lý profile đáng học: engine dạng plugin, SessionManager, kiểm proxy bằng trình duyệt, ping CDP để lấy trạng thái thật.

## Quyết định
- **Agent `browser_host`** (Node.js/TypeScript, `apps/browser-host` trong monorepo) chạy trên mỗi node. Agent quản lý N profile; mỗi profile có Xvfb riêng, Chromium riêng (user-data-dir trên volume), cổng CDP và websockify riêng. API nội bộ có token theo host.
- Bảng `browser_host`, `browser_profile`, `proxy` trong PostgreSQL. Profile được ghim vào host.
- Worker xin **lease profile** (`FOR UPDATE SKIP LOCKED`), ưu tiên profile của checkpoint, sau đó LRU. Trần toàn cục `src:alibaba1688` không tăng theo số profile; thêm bucket `prof:<id>`, `proxy:<id>`.
- `human_task` gắn `browser_profile_id`. VNC đi qua agent theo `profile_id`, xác thực bằng grant ký từ API (Caddy `forward_auth`).
- CDP chỉ nghe trên mạng nội bộ `browsers`. Bản sao lưu profile mã hóa; API chỉ trả tóm tắt cookie.

## Phương án đã cân nhắc
| Phương án | Lý do không chọn |
|---|---|
| Một container `chrome-1688` cho mỗi tài khoản trong Compose | Thêm tài khoản phải sửa Compose; route VNC động; khó lease động |
| Dùng thẳng snailprofile làm dịch vụ | Node/SQLite đơn máy, một API key, một màn hình chung, engine mặc định là antidetect (xung đột HĐ 9.4) |
| Một màn hình Xvfb chung cho mọi profile | Người xử lý thấy cửa sổ của tài khoản khác |

## Hệ quả
- (+) Thêm profile/host không đổi code. Một tài khoản lỗi không chặn tài khoản khác. Human-in-the-loop tách biệt từng profile.
- (−) Thêm một service phải vận hành; cần seccomp/userns cho sandbox Chromium trong container.

## Ghi chú triển khai (Bước 7b/9, 2026-10-12)
- **Agent:** viết bằng TypeScript (`apps/browser-host`, image `deploy/browser-host/Dockerfile`), theo ADR 0013.
  - Mỗi profile có Xvfb `:100+n`, Chromium (CDP `127.0.0.1:9300+n`) và x11vnc (`127.0.0.1:6100+n`).
  - Chỉ agent (cổng 8788, token của host) đi ra ngoài container.
- **VNC đi qua API, không qua Caddy `forward_auth`:**
  - Trình duyệt mở `wss://…/vnc/<host>/<profile>?token=…`.
  - API kiểm token dùng 1 lần (gắn task đã nhận + profile, hạn 15 phút), Origin và quyền operator, rồi nối WebSocket tới `agent /vnc/<profile>` bằng token host.
  - Production chỉ cần Caddy chuyển `/vnc/*` về API. Operation `authorize_vnc` vẫn trả 501, chưa dùng.
- **Token host:** dùng chung giữa container (`BROWSER_HOST_TOKEN`) và API/worker. Phía API/worker lưu mã hóa trong `provider_secret` tên `browser-host:<id>`, đăng ký bằng `make admin ARGS="host add …"`.
- **Heartbeat:** worker gọi `GET /status` của agent mỗi phút. Container trình duyệt không cần quyền DB.
- **Sandbox Chromium bật:**
  - `deploy/browser-host/seccomp-chromium.json` = seccomp mặc định của Docker + `clone/unshare/setns/chroot`, đủ để Chromium tự dựng user/pid/net namespace mà container vẫn `cap_drop: ALL` và `no-new-privileges`.
  - Đã kiểm: renderer có network namespace riêng (không chạm CDP/VNC loopback của profile khác) và seccomp-bpf.
  - `CHROMIUM_NO_SANDBOX=1` chỉ để gỡ lỗi.
- **Policy quản trị Chromium** (`chromium-policy.json`):
  - chặn `file://`, `chrome://`, `view-source:`, `devtools://`, địa chỉ nội bộ (localhost, host.docker.internal, metadata, tên service);
  - chặn tải file, tắt trình quản lý mật khẩu, đồng bộ và tiện ích;
  - nhờ đó người dùng VNC không đọc được token host hay cookie của profile khác.
- **Môi trường của tiến trình con:** Xvfb, Chromium và x11vnc chỉ nhận PATH/HOME/DISPLAY/TZ/LANG, không có token.
- **Còn lại cho production:** đặt container vào mạng chỉ ra Internet (chặn mạng nội bộ ở tầng mạng), ghim digest image và cập nhật Chromium định kỳ, và cân nhắc một uid hoặc một container cho mỗi profile nếu có nhiều tài khoản.
