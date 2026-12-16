# Rà soát Crawl-Lab và kế hoạch

Ứng dụng React dùng TanStack Router, React Query và các component có sẵn. Fastify đăng ký route theo hợp đồng Zod. API dùng Kysely và PostgreSQL. Worker xử lý truy vấn, thu thập, chấm điểm và xuất file. Browser host xử lý phiên trình duyệt 1688. Kho đối tượng lưu bằng chứng. Có 18 migration đến 0017, gồm hai tệp 0008 khác tên.

## Hiện trạng và thứ tự triển khai

1. Giữ quy trình đăng ký, xác minh email, đăng nhập, refresh luân phiên và đăng xuất hiện có. Đăng ký dùng schema nghiêm ngặt và gán operator tại máy chủ. Không đổi viewer sang operator vì sẽ cấp thêm quyền ghi.
2. Giữ kiểm tra quyền sở hữu run ở API. Trước thay đổi, SSE chỉ kiểm tra tài khoản lúc kết nối, VNC chấp nhận operator và liên kết bằng chứng còn hiệu lực khi chủ sở hữu bị khóa. Kiểm tra lại tài khoản cho các kênh này. Ghi log tạo và sửa tài khoản bằng ID.
3. Dashboard cũ chỉ hiện hoạt động gần đây. Tách thống kê Admin khỏi dữ liệu cá nhân. Bảng tài khoản cũ thiếu bộ lọc và xác minh. Dùng lại GET /users và component bảng, biểu mẫu hiện có.
4. Kiểm thử Fastify trên DB tạm, chạy bộ regression và kiểm tra trình duyệt hai vai trò trước khi phát hành nhánh.

## Trang và quyền

- Công khai gồm /login với đăng ký, gửi lại và xác minh. Trang 404 xử lý URL không tồn tại.
- viewer đọc dữ liệu của chính mình tại /, /runs, /runs/$runId và /evidence/$evidenceId. USER tương ứng operator có thêm /runs/new, nhận và xử lý việc của lần chạy cá nhân, nhập và xem danh sách đối chiếu riêng. Quyền tạo lần chạy thuộc operator.
- ADMIN chỉ có /configs, /browser-profiles, /usage, /settings/llm, /settings/sources, /settings/proxies và /settings/users. Phiên đăng nhập từ hồ sơ trình duyệt chỉ xử lý việc không thuộc lần chạy. Admin không kế thừa quyền User.
- Các mức dưới đây áp dụng với phiên đăng nhập. API key còn bị giới hạn scope. Ticket SSE dùng một lần. URL bằng chứng đã ký là quyền truy cập theo liên kết, người có link có thể mở khi còn hạn và chủ sở hữu còn hoạt động. WebSocket VNC yêu cầu nhiệm vụ đã nhận và tài khoản đang hoạt động. Operator chỉ xử lý nhiệm vụ thuộc lần chạy của mình. Việc không gắn với lần chạy chỉ dành cho Admin.

## Danh mục API

Ngoài OpenAPI có POST /api/v1/auth/register, /api/v1/auth/resend-verification và /api/v1/auth/verify-email công khai. Danh sách sau kết hợp x-min-role và danh sách cho phép trong authorize.ts. Điều kiện chi tiết do từng handler kiểm tra.

Phương thức | Đường dẫn | Thao tác | Vai trò được phép
---|---|---|---
GET | /api/v1/api-keys | list_api_keys | Không cấp qua web/API
POST | /api/v1/api-keys | create_api_key | Không cấp qua web/API
DELETE | /api/v1/api-keys/{key_id} | revoke_api_key | Không cấp qua web/API
POST | /api/v1/auth/login | login | Công khai
POST | /api/v1/auth/logout | logout | Công khai
POST | /api/v1/auth/refresh | refresh_token | Công khai
GET | /api/v1/browser-hosts | list_browser_hosts | admin
PATCH | /api/v1/browser-hosts/{host_id} | update_browser_host | admin
GET | /api/v1/browser-profiles | list_browser_profiles | admin
POST | /api/v1/browser-profiles | create_browser_profile | admin
GET | /api/v1/browser-profiles/concurrency | get_browser_concurrency | admin
GET | /api/v1/browser-profiles/{profile_id} | get_browser_profile | admin
PATCH | /api/v1/browser-profiles/{profile_id} | update_browser_profile | admin
GET | /api/v1/browser-profiles/{profile_id}/cookies/summary | get_profile_cookie_summary | admin
POST | /api/v1/browser-profiles/{profile_id}/login-session | open_profile_login_session | admin
POST | /api/v1/browser-profiles/{profile_id}/{action} | run_browser_profile_action | admin
GET | /api/v1/configs | get_active_configs | admin
POST | /api/v1/configs/{kind} | create_config_version | admin
GET | /api/v1/configs/{kind}/schema | get_config_schema | admin
POST | /api/v1/configs/{kind}/validate | validate_config | admin
GET | /api/v1/configs/{kind}/versions | list_config_versions | admin
GET | /api/v1/configs/{kind}/versions/{version_id} | get_config_version | admin
POST | /api/v1/configs/{kind}/versions/{version_id}/activate | activate_config_version | admin
GET | /api/v1/events | stream_events | admin, viewer, operator
POST | /api/v1/events/ticket | create_event_ticket | admin, viewer, operator
GET | /api/v1/evidence/{evidence_id} | get_evidence | viewer, operator
GET | /api/v1/evidence/{evidence_id}/content | get_evidence_content | viewer, operator
GET | /api/v1/exports/{export_id} | get_export | Không cấp qua web/API
GET | /api/v1/exports/{export_id}/download | download_export | Không cấp qua web/API
GET | /api/v1/health | health | Công khai
GET | /api/v1/human-tasks | list_human_tasks | operator
GET | /api/v1/human-tasks/{task_id} | get_human_task | admin, operator
POST | /api/v1/human-tasks/{task_id}/claim | claim_human_task | admin, operator
POST | /api/v1/human-tasks/{task_id}/release | release_human_task | admin, operator
POST | /api/v1/human-tasks/{task_id}/resolve | resolve_human_task | admin, operator
GET | /api/v1/llm/providers | list_llm_providers | admin
PUT | /api/v1/llm/providers/{name}/secret | put_llm_provider_secret | admin
POST | /api/v1/llm/test | test_llm | admin
GET | /api/v1/manual-leads | list_manual_leads | Không cấp qua web/API
POST | /api/v1/manual-leads | create_manual_lead | Không cấp qua web/API
GET | /api/v1/me | get_me | admin, viewer, operator
GET | /api/v1/meta | get_meta | admin, viewer, operator
GET | /api/v1/meta/regions | list_regions | admin, viewer, operator
GET | /api/v1/proxies | list_proxies | admin
POST | /api/v1/proxies/bulk | create_proxies_bulk | admin
GET | /api/v1/proxies/website | get_website_proxy | admin
PUT | /api/v1/proxies/website | set_website_proxy | admin
DELETE | /api/v1/proxies/{proxy_id} | delete_proxy | admin
PATCH | /api/v1/proxies/{proxy_id} | update_proxy | admin
POST | /api/v1/proxies/{proxy_id}/approve | approve_proxy | admin
POST | /api/v1/proxies/{proxy_id}/probe | probe_proxy | admin
POST | /api/v1/proxies/{proxy_id}/revoke | revoke_proxy | admin
GET | /api/v1/ready | ready | Công khai
GET | /api/v1/reference-lists | list_reference_lists | operator
POST | /api/v1/reference-lists | upload_reference_list | operator
POST | /api/v1/reference-lists/{list_id}/activate | activate_reference_list | Không cấp qua web/API
GET | /api/v1/reference-lists/{list_id}/items | list_reference_items | operator
POST | /api/v1/registry-entries | create_registry_entry | Không cấp qua web/API
GET | /api/v1/runs | list_runs | viewer, operator
POST | /api/v1/runs | create_run | operator
GET | /api/v1/runs/consolidated | download_combined_export | Không cấp qua web/API
POST | /api/v1/runs/excel-batch | create_excel_batch | Không cấp qua web/API
GET | /api/v1/runs/excel-batch/{batch_id}/consolidated | download_batch_export | Không cấp qua web/API
POST | /api/v1/runs/excel-preview | preview_excel_runs | Không cấp qua web/API
POST | /api/v1/runs/keyword-preview | preview_run_keywords | operator
GET | /api/v1/runs/{run_id} | get_run | viewer, operator
POST | /api/v1/runs/{run_id}/archive | archive_run | Không cấp qua web/API
POST | /api/v1/runs/{run_id}/cancel | cancel_run | Không cấp qua web/API
GET | /api/v1/runs/{run_id}/events | stream_run_events | viewer, operator
GET | /api/v1/runs/{run_id}/exports | list_run_exports | Không cấp qua web/API
POST | /api/v1/runs/{run_id}/exports | create_export | Không cấp qua web/API
GET | /api/v1/runs/{run_id}/quality-gate | get_run_quality_gate | viewer, operator
GET | /api/v1/runs/{run_id}/queries | list_run_queries | viewer, operator
POST | /api/v1/runs/{run_id}/recompute | recompute_run | Không cấp qua web/API
POST | /api/v1/runs/{run_id}/retry-blocked | retry_blocked_queries | Không cấp qua web/API
GET | /api/v1/runs/{run_id}/snapshots | list_run_snapshots | viewer, operator
GET | /api/v1/runs/{run_id}/suppliers | list_run_suppliers | viewer, operator
GET | /api/v1/runs/{run_id}/suppliers/{supplier_id} | get_run_supplier | viewer, operator
GET | /api/v1/schedules | list_schedules | Không cấp qua web/API
POST | /api/v1/schedules | create_schedule | Không cấp qua web/API
POST | /api/v1/schedules/validate | validate_schedule | Không cấp qua web/API
DELETE | /api/v1/schedules/{schedule_id} | delete_schedule | Không cấp qua web/API
PATCH | /api/v1/schedules/{schedule_id} | update_schedule | Không cấp qua web/API
GET | /api/v1/sources/credentials | list_source_credentials | admin
GET | /api/v1/sources/health | list_source_health | admin
DELETE | /api/v1/sources/nexscope/credentials | delete_nexscope_credentials | admin
GET | /api/v1/sources/nexscope/credentials | get_nexscope_credentials | admin
PUT | /api/v1/sources/nexscope/credentials | put_nexscope_credentials | admin
PUT | /api/v1/sources/{source}/credentials | put_source_credentials | admin
GET | /api/v1/suppliers/{supplier_id}/history | get_supplier_history | viewer, operator
POST | /api/v1/uploads | upload_file | Không cấp qua web/API
GET | /api/v1/usage | get_usage | admin
GET | /api/v1/users | list_users | admin
POST | /api/v1/users | create_user | admin
PATCH | /api/v1/users/{user_id} | update_user | admin
GET | /api/v1/vnc/authorize | authorize_vnc | Công khai
