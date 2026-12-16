# 05 — Xử lý dữ liệu

Mọi bước sau `extract` là **hàm thuần** trong `core/`: nhận claim + config, trả kết quả. Không gọi mạng, không đọc đồng hồ (thời điểm "hôm nay" truyền vào từ `run.started_at`), sắp xếp ổn định. Nhờ vậy đáp ứng NFR-01.

## 5.1 Sinh từ khóa (W0)

Đầu vào: `brand_keys[]`, `city_key`, `supplier_types[]`, `extra_keywords[]`, config `keywords`.

`city_key` là một thành phố cấu hình sẵn (`keywords.cities`, có alias và mã vùng ĐT) **hoặc** một mã hành chính bất kỳ của Trung Quốc đại lục: 2 số = tỉnh, 4 số = thành phố, 6 số = quận/huyện (danh mục `modood/Administrative-divisions-of-China` 2023, giấy phép WTFPL, sinh bằng `scripts/build-regions.ts`). Khi là mã, tên dùng trong truy vấn lấy từ danh mục (quận đi kèm tên thành phố: `广州天河区`). Bộ truy vấn có thể xem trước, không tốn phí, qua `POST /runs/keyword-preview`.

1. **Template**: tích Descartes có kiểm soát. Ví dụ:
   - `{brand_cn} {type_term} {city_cn}` → `雅诗兰黛 批发 广州`
   - `{product_alias} {type_term} {city_cn}` → `小棕瓶 总代理 广州`
   - `{brand_cn} {city_cn} 贸易有限公司`
2. **Biến thể LLM** (tác vụ `keyword_variants`, prompt `@v2`): sinh tối đa `llm_variants_max` (mặc định 8) truy vấn mới. Bộ lọc bắt buộc: phải chứa tên brand TQ hoặc alias sản phẩm, và chứa tên thành phố hoặc từ chỉ loại hình; không quá 60 ký tự, không URL, thẻ HTML, xuống dòng hay toán tử tìm kiếm (`site:`, `-`, `OR`). Truy vấn trùng (sau NFKC + gộp khoảng trắng) bị loại.
3. Cắt theo `max_queries` (mặc định 30), ưu tiên template rồi tới LLM.
4. Gán nguồn: mỗi truy vấn sinh 1 dòng `query_log` cho mỗi nguồn bật (`baidu`, `bing_cn`, `alibaba1688`). 1688 dùng biến thể ngắn hơn (bỏ thành phố, lọc thành phố bằng bộ lọc khu vực của 1688 nếu có).
5. **Đóng băng**: lưu `query_log` + `run.keyword_set_sha256`. Bộ này là "bộ từ khóa đã thống nhất" theo HĐ 4.5.

## 5.2 Discovery & fetch (W1, W2)

### Nguồn

| Nguồn | Discover | Fetch/evidence | Ghi chú |
|---|---|---|---|
| Baidu | DataForSEO SERP, độ sâu `depth` | Website qua `fetch` | URL `baidu.com/link?url=` được resolve redirect (HEAD, tối đa 5 bước). Bỏ kết quả quảng cáo |
| Bing CN | DataForSEO SERP (`location`/`language` zh-CN) | Như trên | Nguồn đối chiếu độc lập |
| 爱采购 (`baidu_b2b`) | DataForSEO Bing, truy vấn gửi kèm `site:b2b.baidu.com` (`site_filter`) | Chỉ giữ trang shop `b2b.baidu.com/shop/<id>` (trang tab/redirect quy về shop); hồ sơ shop (địa chỉ, người đại diện, vốn) đọc từ JSON nhúng trong trang | Mặc định tắt. Mỗi shop là một source group `dir:b2b.baidu:<id>` |
| Website | — | HTTP (undici); nếu `text_len < render_threshold` hoặc phát hiện SPA thì browser-pool | Thêm trang phụ: anchor chứa `联系我们 联系方式 关于我们 公司简介 公司介绍`, tối đa `max_pages_per_domain` |
| 1688 | Tìm trong chrome-1688 qua CDP: trang kết quả → danh sách shop/offer | Trang shop (公司档案/联系方式) + trang offer: lấy **DOM** theo selector cấu hình, chụp màn hình | LLM chỉ là phương án dự phòng khi selector hỏng |
| AMap | Web Service API (keywords + city) nếu có key | JSON → evidence dạng `application/json` | Tắt khi không có key |
| Lead tay | API `POST /manual-leads` | Nếu là URL công khai thì đưa vào `fetch` như website; nếu là ID tài khoản thì chỉ tạo claim từ ghi chú người nhập | `source_type=manual_social` |
| Tra cứu DN | API `POST /registry-entries` | Evidence dạng form (người nhập + ảnh tải lên tùy chọn) | `source_type=registry` |

### Chuẩn hóa URL
- Hạ chữ thường host, bỏ `www.`.
- Bỏ fragment và tham số theo dõi (`utm_*`, `spm`, `from`, `tracelog`…; danh sách nằm trong cấu hình).
- Sắp xếp query string; bỏ dấu `/` thừa.
- `url_sha256 = sha256(normalized_url)`.

### Lọc trước khi fetch
Bỏ domain trong danh sách loại trừ (cấu hình): công cụ tìm kiếm, mạng xã hội lớn, trang tin tức, sàn TMĐT không thuộc phạm vi. Domain thư mục doanh nghiệp (vd. trang niêm yết B2B) **vẫn fetch** nhưng gắn `site_kind=directory` để tính source group (§5.4).

### Evidence
- HTML gốc (gzip), text chính (Readability, gzip), ảnh chụp WebP full-page (cắt `max_height`) + thumbnail.
- Metadata: `http_status`, `final_url`, `fetched_at`, `render_mode` (`http|browser|cdp`), `egress`, `charset`, `content_sha256`.
- Trang chặn/CAPTCHA cũng được lưu làm bằng chứng cho lý do `blocked`.
- **Trang không phải nhà cung cấp** (`sources.website.page_kind`, port từ crawl-lab): trang tin/blog (host báo chí, đường dẫn `/news/…`, tiêu đề kiểu 测评/好用吗, JSON-LD `Article`), tin tuyển dụng (host tuyển dụng hoặc tiêu đề 招聘/岗位) và trang chính hãng (`keywords.brands.*.official_domains`) vẫn lưu làm bằng chứng nhưng chỉ sinh claim `page_kind`: không trích thông tin, không theo trang phụ, không gửi LLM, không chụp ảnh. Khi tính lại, mọi claim của bằng chứng có `page_kind` bị bỏ qua (áp được cho run cũ qua `run reanalyze`).
- Ảnh chụp do job `render` trên `browser-pool` thực hiện, cho mọi trang fetch thành công có `relevance ≥ ngưỡng`. Relevance là heuristic rẻ: có tên brand/alias, có SĐT/địa chỉ, có từ loại hình.
- **SSRF khi chụp ảnh.** Trình duyệt tự tra DNS và tự đi theo redirect, nên chặn ở tầng `route` của Playwright không đủ: review bảo mật đã chứng minh redirect, WebSocket và DNS rebinding đều lọt qua. Vì vậy:
  - Mọi context của trình duyệt đi qua **egress proxy của worker** (`apps/worker/src/render/egress-proxy.ts`). Proxy kiểm SSRF và cổng cho từng kết nối, kể cả mỗi bước redirect và WebSocket (CONNECT), rồi kết nối thẳng tới IP đã kiểm. Proxy dùng `bypass: <-loopback>` để không có ngoại lệ cho localhost và yêu cầu mật khẩu ngẫu nhiên theo process.
  - Các lớp phòng thủ bổ sung:
    - chặn ở tầng `route`;
    - đóng mọi WebSocket;
    - xóa `RTCPeerConnection` khỏi trang, vì UDP của WebRTC không đi qua proxy;
    - không tải file, không service worker;
    - User-Agent trung thực `SourcingBot`;
    - chỉ chụp phần đầu trang (`max_height_px`), không chụp full-page vô hạn.
  - Chụp ảnh cũng đi qua circuit và rate theo domain như fetch. Trang trả 4xx thì không lưu ảnh và không thử lại.
  - Mọi job `render` nằm trên một hàng đợi tuần tự `render` để giới hạn RAM.
  - Yêu cầu triển khai cho `browser-pool`:
    - mạng Docker riêng, không thấy `postgres`/`minio`;
    - chỉ đi ra ngoài qua proxy của worker;
    - khởi động Chromium với `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`;
    - `run-server` đặt sau đường dẫn bí mật (`BROWSER_WS_ENDPOINT`).

### SSRF guard (bắt buộc cho fetch)
Chỉ `http/https`. Resolve DNS (**cả A và AAAA**) rồi từ chối nếu bất kỳ IP nào thuộc các dải sau (kiểm lại ở mỗi redirect):
- IPv4: private, loopback, link-local, CGNAT, multicast, dải mạng Docker, metadata `169.254.169.254`;
- IPv6: `::/128`, `::1/128`, `fc00::/7`, `fe80::/10`, `ff00::/8`, `100::/64`, `2001:db8::/32`, `::ffff:0:0/96` (IPv4-mapped), `64:ff9b::/96` (NAT64), `2002::/16` (6to4). Ba dải cuối bị từ chối toàn bộ, kể cả khi IPv4 nhúng bên trong là công khai: website thật không công bố bản ghi AAAA dạng này.

Kết nối thẳng tới **IP đã kiểm** (pin IP qua `connect.lookup` của undici Agent) để tránh DNS rebinding giữa lúc kiểm và lúc kết nối.

Giới hạn: redirect ≤ 5 (redirect thủ công, mỗi bước kiểm lại), body ≤ 8 MB (kể cả sau giải nén, chống zip bomb), tổng thời gian cả chuỗi ≤ 30s. URL có `user:pass@` bị từ chối. Fetcher không theo `meta refresh`/JavaScript; việc đó thuộc renderer.

Phân loại kết quả (`packages/infra/src/http/classify.ts`): 2xx có dấu hiệu trang xác minh/CAPTCHA (URL, `<title>`, hoặc nội dung nếu trang ngắn) → `blocked(CAPTCHA)`; URL đăng nhập → `blocked(LOGIN_REQUIRED)`; 401/403 → `blocked`; 404/410/4xx khác → lỗi cuối; 429/5xx/timeout → retry (tôn trọng `Retry-After`); DNS NXDOMAIN, TLS → lỗi cuối.

robots.txt (`respect_robots`): 4xx coi như không có luật; 5xx hoặc không tải được thì tạm coi là cấm trong 10 phút (như Google), sau đó thử lại. Kết quả 2xx được cache 24 giờ theo origin.

## 5.3 Trích xuất (W3)

### Schema đầu ra (rút gọn)
```ts
const quoted = <T extends z.ZodType>(value: T) =>
  z.object({ value, quote: z.string() });              // quote: câu nguyên văn trong text trang
const q = quoted(z.string());

export const Extraction = z.object({
  is_relevant: z.boolean(),                            // trang có nói về một doanh nghiệp/shop cụ thể không
  company_name: q.nullable(),
  legal_name: q.nullable(),
  uscc: q.nullable(),
  phones: z.array(q).default([]),
  wechat_ids: z.array(q).default([]),
  emails: z.array(q).default([]),
  address: q.nullable(),
  contact_person: q.nullable(),
  brands: z.array(q).default([]),
  wholesale_signals: z.array(q).default([]),           // 批发, 一件代发, 起批…
  moq: q.nullable(),
  price_info: z.array(q).default([]),
  scale_signals: z.array(q).default([]),               // 仓库, 面积, 员工…
  trade_signals: z.array(q).default([]),               // 进出口, 跨境, 供应链…
  self_described_type: q.nullable(),                   // 总代理, 经销商, 工厂…
  founded: q.nullable(),
  authorization_claims: z.array(q).default([]),        // 官方授权, 一级代理…
});
```
Trường 1688 (lấy bằng DOM, lưu claim với tiền tố `1688.`, ví dụ `1688.business_model`, `1688.badges`; export đọc theo đường dẫn `1688.*`): `shop_name`, `company_name`, `business_model` (生产厂家/经销批发/…), `location`, `chengxintong_years`, `badges[]`, `service_scores{}`, `repeat_rate`, `sales_volume`, `listed_brands[]`, `price_tiers[]`, `moq`, `contact_person`, `phones[]`, `wechat`, `shop_url`, `offer_urls[]`.

### Kiểm câu trích
`canon(s) = opencc_t2s(NFKC(s))`, xóa mọi khoảng trắng và ký tự zero-width.

Giữ field nếu và chỉ nếu `canon(quote) ⊂ canon(page_text)` **và** `canon(value)` (hoặc phần số của nó với SĐT/USCC) xuất hiện trong `canon(quote)`. Không thỏa thì bỏ field, ghi `llm_call.dropped_fields`.

### Từ extraction sang claim
Mỗi giá trị hợp lệ thành 1 `claim`: `field`, `raw_value`, `norm_value` (§5.4), `quote`, `evidence_id`, `source_type`, `source_group`, `collected_at = evidence.fetched_at`, `llm_call_id` (null nếu lấy từ DOM).

Trang `is_relevant=false` không sinh claim, nhưng evidence vẫn giữ.

**Tín hiệu theo luật (không cần LLM)**: brand mục tiêu, từ bán sỉ và tên công ty trong tiêu đề. Câu nào nhắc brand/sản phẩm mục tiêu cạnh máy móc (灌装机…), nguyên liệu (原料, 膏体…), vỏ chai/bao bì (空瓶, 包材…) hoặc hướng dẫn (教程…) mà không nói tới thành phẩm (成品, 正品, 现货, 专柜) sinh claim `wrong_form` thay cho lần nhắc brand. Luật phân loại `wrong_form_only` gán `unrelated` khi chỉ có các câu đó; cờ `WRONG_FORM` (warning) khi có lẫn.

## 5.4 Chuẩn hóa & nhóm nguồn

| Trường | Chuẩn hóa |
|---|---|
| SĐT | `libphonenumber-js` (metadata `max`) region CN, ra E.164. Ghi `kind` (mobile/fixed/400/800) và `area_code` |
| USCC | Bỏ khoảng trắng, viết hoa. Hợp lệ khi đủ 18 ký tự, đúng bảng ký tự và đúng checksum GB 32100-2015 (port từ `stdnum.cn.uscc`). `region6` = ký tự 3–8 |
| Địa chỉ | Bộ tách tỉnh/thành/quận của `@sourcinghub/core` (thành phố trực thuộc TW, hậu tố 省/市/区/县) + phần còn lại. `addr_key = province|city|district|canon(rest)` |
| Tên DN | `canon`, bỏ hậu tố pháp lý (`有限公司`, `有限责任公司`, `股份有限公司`, `商行`, `经营部`…) và tiền tố địa danh để ra `name_core`. Giữ bản đầy đủ làm `legal_name_norm` |
| Domain | `tldts` lấy registrable domain (Public Suffix List) |
| WeChat | Hạ chữ thường, bỏ khoảng trắng |
| Brand | Ánh xạ alias về brand key qua `keywords.brands[*].aliases` |

### Source group
| Loại evidence | `source_group` |
|---|---|
| Website của chính DN | `site:<registrable_domain>` |
| Trang thư mục/rao vặt | `dir:<simhash_bucket>`: simhash 64-bit của text chính, các trang lệch ≤ 3 bit chung nhóm, nên trang sao chép nhau chỉ tính 1 |
| 1688 | `1688:<shop_id>` |
| AMap | `amap:<poi_id>` |
| Tra cứu DN | `registry` |
| Lead MXH | `social:<platform>:<account_id>` |

Trang thư mục mà nội dung trỏ về website DN (có link + trùng SĐT) được gán `site:<domain đó>`. Trang dẫn về chính website công ty chỉ tính 1 nguồn (PL01 §5).

## 5.5 Loại trùng (union-find)

**Nút** = một *mention*: tập claim từ một nguồn gốc của một thực thể (một domain DN, một shop 1688, một trang thư mục, một lead, một POI).

**Cạnh mạnh** (gộp ngay):
1. Cùng USCC hợp lệ.
2. Cùng SĐT E.164, trừ số nằm trong `shared_phone_blocklist` (hotline nền tảng) hoặc xuất hiện ở > `max_entities_per_phone` (mặc định 3) mention có tên khác hẳn nhau.
3. Cùng registrable domain *của chính DN* (không áp cho domain nền tảng/thư mục).

**Cạnh yếu**: `token_set_ratio(name_core) ≥ 92` **và** cùng `province|city|district` **và** `ratio(addr rest) ≥ 85`.

**Chống gộp nhầm**: trước khi nối hai cụm, nếu hợp của chúng chứa ≥ 2 USCC hợp lệ khác nhau thì **không nối** và ghi `dedup_conflict` để hiển thị. Riêng cạnh yếu còn bị chặn khi một trong hai cụm đã có USCC khác cụm kia.

Thứ tự xử lý: cạnh mạnh trước, cạnh yếu sau. Nút duyệt theo `mention_key` tăng dần (tất định).

**Supplier**: mỗi cụm thành một supplier. Định danh ổn định giữa các snapshot: `supplier_key = min(uscc) hoặc min(phone) hoặc min(domain) hoặc hash(name_core|addr_key)`. Giá trị canonical theo từng trường: giá trị có nhiều source group nhất, hòa thì ưu tiên `registry > site > 1688 > dir > social`, rồi theo thứ tự chữ.

## 5.6 Đánh dấu "Mới"

So từng supplier với `reference_list` (đã chuẩn hóa như §5.4) theo các khóa: `name_core` (ratio ≥ 95), `shop_id`, domain, SĐT, WeChat. Khớp bất kỳ khóa nào thì `is_new=false`, ghi khóa khớp. Danh sách đối chiếu ghim theo version tại thời điểm run.

## 5.7 Phân loại

Nhãn: `wholesaler`, `distributor`, `trading`, `supply_chain`, `oem`, `retail`, `unrelated`.

1. LLM (`classify`) nhận tóm tắt claim của supplier, trả `{label, reason, quotes[]}`.
2. **Luật ghi đè** (`classify_rules` trong cấu hình), áp theo thứ tự, luật đầu tiên khớp thắng:
   - 1688 `business_model = 生产厂家` hoặc claim có `工厂|代工|OEM|ODM|加工厂` dưới dạng tự mô tả → `oem`
   - `self_described_type` ∈ {`总代理`, `一级代理`, `经销商`} → `distributor`
   - `零售|专柜|门店|实体店` và không có wholesale signal → `retail`
   - Không có brand mục tiêu và không có từ mỹ phẩm → `unrelated`
3. Lưu `type`, `type_source` (`rule:<id>` hoặc `llm`), `type_reason`. Kết quả LLM được cache, nên vẫn tất định.

## 5.8 Cross-check

Áp cho các trường `legal_name`, `phone`, `address`, `uscc`:

| Trạng thái | Điều kiện (xét theo thứ tự) |
|---|---|
| `verified` | Giá trị canonical khớp `registry_entry` (tên chuẩn hóa / USCC / địa chỉ cùng quận + ratio ≥ 85) |
| `conflict` | Trường đơn trị (tên, USCC, địa chỉ): ≥ 2 giá trị khác nhau, mỗi giá trị từ source group khác nhau. SĐT: các group đều có SĐT nhưng không có số nào chung giữa ≥ 2 group |
| `cross_checked` | Giá trị canonical có ≥ 2 source group khác nhau |
| `unverified` | Chỉ 1 source group |

Kiểm logic bổ sung (kết quả dùng cho cờ, §5.9):
- USCC: checksum; `region6` có tiền tố khớp mã hành chính thành phố đã chọn (`cities.<key>.admin_prefix`, vd. Quảng Châu `4401`).
- SĐT cố định: mã vùng khớp `cities.<key>.area_codes` (Quảng Châu `020`). Di động: không so tỉnh/thành (libphonenumber-js không có geocoder).

## 5.9 Cờ rủi ro

Luật nằm trong `risk_rules.yaml`. Mỗi luật có `id`, `level`, `when` (DSL giới hạn, xem bên dưới), `message`. Cờ luôn kèm `claim_id` làm căn cứ (URL + câu trích), hoặc `computed` cho cờ do tính toán.

| Mức | Cờ (id) | Căn cứ |
|---|---|---|
| critical | `COUNTERFEIT_KW` | Claim/text có `高仿 精仿 原单 A货 1:1 复刻` |
| critical | `REG_REVOKED` | `registry_entry.reg_status ∈ {吊销, 注销}` |
| critical | `USCC_INVALID` | USCC có nhưng sai checksum |
| critical | `NO_LEGAL_ENTITY` | Đã tra cứu (`registry_entry.found=false`) |
| note | `REGISTRY_PENDING` | Supplier trong Shortlist chưa có kết quả tra cứu DN. Chỉ hiển thị, không trừ điểm, để người đọc không nhầm điểm `legal_verified=0,5` là đã kiểm |
| warning | `AUTH_CLAIM_PREMIUM` | `authorization_claims` chứa `官方授权 一级代理 总代理` với brand thuộc `premium_brands` |
| warning | `YOUNG_COMPANY` | Ngày thành lập < 1 năm trước `run.started_at` |
| warning | `SCOPE_NO_COSMETICS` | `business_scope` không chứa `化妆品` (hoặc từ đồng nghĩa) |
| warning | `PHONE_CONFLICT`, `ADDRESS_CONFLICT` | Cross-check `conflict` |
| warning | `SOCIAL_ONLY` | Mọi source group đều là `social:*` |
| note | `SINGLE_SOURCE` | Mọi trường cốt lõi đều `unverified` |
| note | `OUT_OF_CITY` | Mã vùng / USCC region / địa chỉ khác thành phố đã chọn |

DSL `when`: chỉ cho phép các toán tử khai báo sẵn (`any_claim_matches(field, regex)`, `registry_in(field, values)`, `verification_is(field, status)`, `age_years_lt(n)`, `all_groups_kind(kind)`…). Không `eval` mã tùy ý. Thêm toán tử mới là thay đổi code (HĐ 12.1).

## 5.10 Scoring & Shortlist

Thang 100, trọng số mặc định theo PL01 §7, nằm trong `scoring.yaml`:

| Tiêu chí | W | Điểm thành phần s ∈ [0,1] |
|---|---|---|
| `type_match` | 25 | 1 nếu `type` ∈ loại đã chọn; 0,5 nếu thuộc `near_types[loại đã chọn]`; 0 nếu `oem`/`retail`/`unrelated` |
| `legal_verified` | 20 | 1 nếu USCC/tên `verified`; 0,5 nếu có USCC hợp lệ nhưng chưa tra; 0 còn lại |
| `brand_mention` | 15 | 1 nếu brand mục tiêu xuất hiện ở ≥ 2 source group; 0,5 nếu 1; 0 nếu không |
| `crosscheck_level` | 15 | (số trường trong {tên, SĐT, địa chỉ} có trạng thái ≥ `cross_checked`) / 3 |
| `years_active` | 15 | 0 nếu < 1 năm; `(y − 1) / 4` nếu 1 ≤ y < 5; 1 nếu ≥ 5; 0 nếu không rõ |
| `city_match` | 10 | 1 nếu có địa chỉ và khớp thành phố; 0 còn lại |

```
raw    = Σ W_i × s_i
total  = clamp(raw − warning_penalty × số_cờ_warning, 0, 100)      # warning_penalty mặc định 10
```
`score.breakdown` lưu từng tiêu chí: `{weight, s, points, reason, claim_ids[]}`.

**Khu vực** (`supplier_version.region_status`): `match` nếu có ít nhất một địa chỉ / mã vùng USCC / mã vùng ĐT bàn nằm trong khu vực của run; `outside` nếu không có cái nào trong và có ít nhất một cái ở nơi khác; còn lại `unknown`. Địa chỉ được định vị bằng danh mục hành chính (tên đường trùng tên địa danh như `中山五路` không tính; tên quận trùng nhau phân xử theo thành phố đi kèm; mơ hồ → `unknown`, không bao giờ `outside`).

**Shortlist**: loại supplier có cờ `critical`, `type ∈ {oem, unrelated}` (và `retail` theo cấu hình), hoặc `region_status = outside` khi `shortlist.exclude_outside_region` bật (mặc định). Nhà cung cấp ngoài khu vực có danh sách riêng (`list=outside`) và sheet Excel "Ngoài khu vực". Còn lại sắp xếp theo `total` giảm dần, hòa thì theo `supplier_key`. Lấy `shortlist_size` (mặc định 30) bản ghi có `total ≥ shortlist_min_score`. Longlist = mọi supplier có `is_relevant`.

## 5.11 Xuất Excel / CSV

Một file cho mỗi lần export, gắn `snapshot_id`. Cột và sheet điều khiển hoàn toàn bằng `export_columns.yaml` (bật/tắt, thứ tự, nhãn, độ rộng), nên đáp ứng PL03 #14.

| Sheet | Nội dung |
|---|---|
| `Hướng dẫn` | Thông tin run, chú giải màu, cách đọc |
| `Shortlist` | Mỗi supplier 1 dòng; cột theo nhóm PL01 §4 |
| `Longlist` | Như trên, toàn bộ |
| `Bằng chứng` | Mỗi claim 1 dòng: supplier, trường, giá trị, câu trích, URL nguồn, link ảnh (qua API), loại nguồn, ngày thu thập |
| `Rủi ro` | Mỗi cờ 1 dòng: supplier, mức, mã, mô tả, URL + câu trích căn cứ |
| `Việc chờ người` | Human task mở/hết hạn: loại, supplier/query, lý do, link UI |
| `Cấu hình lần chạy` | Input, config version id + sha theo từng loại, model LLM đã dùng, bảng key–value |
| `Log discovery` | PL01 §11, gồm 3 bảng trong cùng sheet: (1) mỗi query/nguồn: thời điểm, trạng thái, số kết quả, lý do, số lần chạy lại; (2) tổng hợp theo nguồn: số truy vấn đã chạy/tổng, thành công, số supplier; (3) **URL → supplier**: mỗi URL thu được, nguồn, query, trạng thái fetch, supplier được **tạo** (lần đầu xuất hiện trong run) hoặc **cập nhật** bởi URL đó (join `raw_hit → evidence → claim → supplier_claim → supplier_version`) |

Sheet `Hướng dẫn` (luôn đứng đầu), nội dung tối thiểu:
1. Run #ID · brand · thành phố · loại supplier · trạng thái · thời gian bắt đầu/kết thúc · snapshot.
2. "Bắt đầu từ sheet Shortlist."
3. Chú giải màu (ô mẫu): critical, warning, note, nhãn Mới.
4. Bảng giải nghĩa cột (lấy từ `export_columns.yaml`), trạng thái xác minh, mã cờ rủi ro.
5. Cách mở link bằng chứng (xem dưới) và font chữ Trung.

Link bằng chứng: mặc định trỏ tới **route của web UI** `https://<host>/evidence/{id}?kind=shot`. Web UI tự đưa người dùng qua đăng nhập (nếu cần) rồi hiển thị ảnh. Không trả JSON 401 trần cho người mở từ Excel. Tùy chọn `evidence_link: signed` nhúng token đọc-only ký HMAC, gắn `export_file.id`, TTL cấu hình (mặc định 30 ngày). Dùng khi cần gửi file cho người không có tài khoản; đổi lại link có thể bị chia sẻ tiếp.

Định dạng:
- Hàng tiêu đề đóng băng, autofilter.
- Màu cờ: critical đỏ, warning cam, note vàng.
- Font CJK cấu hình được (mặc định `Microsoft YaHei`). exceljs không nhúng font, nên trên macOS Excel tự thay bằng `PingFang SC`; sheet Hướng dẫn ghi chú điều này.
- Cột có `wrap: true` thì bật text wrap; `width` tính theo đơn vị ký tự (độ rộng cột của Excel).
- `field` dạng `a.b` là đường dẫn trong `supplier_version.canonical` (vd. `1688.badges` → `canonical["1688"]["badges"]`); phần tử là khóa chuỗi, không phải chỉ số mảng.
- Hyperlink theo chế độ link ở trên (mặc định route UI `https://<host>/evidence/{id}?kind=shot`).
- **Escape giá trị bắt đầu bằng `= + - @`** để chống formula injection.

CSV: zip gồm một file cho mỗi sheet, UTF-8 có BOM.
