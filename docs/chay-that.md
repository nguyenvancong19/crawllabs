# Chạy thật trên máy local (trước khi có API Bước 7)

Tài liệu cho người vận hành/dev. Mục tiêu: chạy một run thật (DataForSEO + website thật, LLM tùy chọn) và lấy file Excel.

## Cách chính: giao diện web

```bash
make local-ui
```

Lần đầu script hỏi email + mật khẩu admin (≥ 12 ký tự), rồi chạy worker + API + web và mở http://localhost:5180. Trên web:

1. **Cài đặt → Nguồn dữ liệu**: nhập API login/password DataForSEO. Thiếu bước này thì không tạo được run Baidu/Bing.
2. **Cấu hình**: sửa YAML (từ khóa, chấm điểm, rủi ro, cột Excel…), bấm *Kiểm tra* để xem lỗi và thay đổi, rồi *Lưu version mới*. Muốn bật LLM: sửa `llm` (model + pricing), sau đó **Cài đặt → Nhà cung cấp LLM** để nhập API key và bấm thử.
3. **Lần chạy → Tạo lần chạy**: chọn brand, thành phố, loại hình, nguồn. Trang chi tiết cập nhật trực tiếp: tiến độ truy vấn, supplier, chi phí.
4. Xem Shortlist/Longlist, chi tiết supplier (câu trích, bằng chứng), log discovery. Tab **Xuất file** để tải Excel (tự tạo khi run xong, hoặc tạo lại bất kỳ lúc nào).
5. **Người dùng**: thêm tài khoản operator/viewer. **Chi phí**: chi tiêu theo ngày/run và ngân sách tháng.

Ctrl-C trong terminal để dừng cả ba dịch vụ. Log nằm trong `data/local-test/`.

### Tài khoản 1688 (trình duyệt + đăng nhập qua VNC)

`make local-ui` dựng thêm container `browser-host`, chạy Chromium thật cho từng tài khoản. Lần đầu build image mất vài phút.

1. **Trình duyệt & tài khoản → Tạo profile** (admin): nhãn, tên tài khoản (chỉ để hiển thị, **không** nhập mật khẩu ở đây), máy chủ `sg`.
2. Bấm **Khởi động**, rồi **Đăng nhập**. Màn hình Chromium của profile hiện ngay trên web. Tự đăng nhập 1688 bằng tài khoản Bên A cấp (kể cả mã SMS hay thanh trượt), rồi bấm **Đã xong**.
3. Hệ thống kiểm phiên thật. Đúng thì profile chuyển **Sẵn sàng**; chưa đăng nhập được thì báo lý do và giữ màn hình mở.
4. Phiên đăng nhập lưu trong volume `browser_profiles`, còn nguyên sau khi khởi động lại. Worker kiểm phiên định kỳ. Mất phiên thì tạo **Việc chờ người** (hộp thư ở menu trái).

Hệ thống không bao giờ tự giải CAPTCHA hay đăng nhập hộ (HĐ 9.4). Run có `alibaba1688` chỉ chạy nguồn này khi có ít nhất một profile **Sẵn sàng**, browser-host online, `SECRETS_KEK` đã đặt, và trong `active_hours` (08:00–23:00 giờ Thượng Hải; ngoài giờ thì truy vấn được hoãn 5 phút một lần).

#### Kiểm kịch bản PL03 #10 (mất phiên giữa run)

1. Đặt `chat_id` Telegram trong cấu hình notify (và bot token ở provider secret `telegram`) để nhận tin.
2. Tạo run có `--sources baidu,alibaba1688`. Chờ tới khi Nhật ký truy vấn có dòng 1688 `running`.
3. Đăng xuất 1688 trong màn hình VNC của profile (hoặc xóa cookie phiên).
4. Kiểm: truy vấn 1688 chuyển `waiting_human`; **Việc chờ người** có việc `login_1688`/`captcha`; Telegram nhận tin "Cần người thao tác" (một lần cho mỗi việc); các truy vấn Baidu vẫn chạy tiếp; profile chuyển **Cần đăng nhập**.
5. Nhận việc, đăng nhập lại trong VNC, bấm **Đã xong**. Hệ thống kiểm phiên thật (chưa đăng nhập thì báo 409 và giữ việc mở).
6. Kiểm: truy vấn 1688 tiếp tục đúng URL đang dở (không bỏ qua từ khóa), run về `completed`. Không xử lý trong 4 giờ thì truy vấn kết thúc `HUMAN_TIMEOUT` và run thành `completed_with_pending`.
7. Lưu ảnh màn hình các bước 4 và 6 cùng file Excel làm biên bản.

## Cách dòng lệnh: một lệnh

```bash
make local-e2e     # miễn phí: SERP/LLM/website giả → Excel mẫu ở data/local-test/e2e-export-*.xlsx
make local-real    # chạy thật Estée Lauder + Lancôme, Quảng Châu, nguồn Baidu
make local-real ARGS="--brands estee_lauder --types wholesaler --sources baidu,bing_cn --llm-config llm.local.yaml"
```

`scripts/local-test.sh real` tự làm các bước dưới đây theo thứ tự:
1. Kiểm tra công cụ, bật Docker, `pnpm install` nếu cần.
2. Tạo `.env` và sinh `SECRETS_KEK` + `EVIDENCE_LINK_SECRET` (chỉ điền khi đang trống).
3. Bật PostgreSQL + MinIO, chạy migration.
4. Chạy worker nền, log ở `data/local-test/worker-*.log`.
5. Hỏi API login/password DataForSEO nếu chưa có. Phần nhập password được ẩn.
6. Chạy `doctor`.
7. Hỏi xác nhận trước khi tốn phí.
8. Tạo run, theo dõi tiến độ, tải Excel về `data/local-test/run-<id>-*.xlsx`.
9. Dừng worker.

`--keep-worker` giữ worker chạy sau khi xong. `--yes` bỏ câu hỏi xác nhận. Đang chạy mà Ctrl-C thì run vẫn còn trong DB: chạy `make worker` rồi `scripts/local-test.sh status <id>` để xem tiếp.

Các mục dưới đây là những bước script làm, để làm tay hoặc khi cần sửa.

## 1. Chuẩn bị một lần

```bash
make install
make dev-up                       # PostgreSQL :55432 + MinIO :59000
cp .env.example .env              # .env không bao giờ commit
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
#   → dán vào SECRETS_KEK= trong .env (mất KEK = mất toàn bộ secret đã lưu)
make migrate
```

## 2. Secret

Giá trị đọc từ bàn phím (không hiện) hoặc từ pipe. Không bao giờ in ra.

```bash
make admin ARGS="secret set dataforseo"
#   nhập: {"login": "<API login>", "password": "<API password>"}   (lấy ở app.dataforseo.com → API Access)
make admin ARGS="secret list"
```

Bật thêm hạn mức chi tiêu ngay trên console DataForSEO và console nhà cung cấp LLM (PL03 #12). Hạn mức đó cộng thêm vào budget trong hệ thống.

## 3. LLM (tùy chọn)

Không cấu hình LLM thì run vẫn chạy đầu → cuối. Claim chỉ đến từ luật (SĐT, USCC, địa chỉ, tên pháp nhân, từ khóa rủi ro), còn loại hình mặc định theo luật.

Để bật LLM:

```bash
make admin ARGS="config show llm" > llm.local.yaml
```

Sửa `llm.local.yaml`:
- `tasks.extract.model`, `tasks.classify.model`, `fallbacks`: dạng `"<provider>/<model id>"`. `<provider>` phải có trong `providers`. Model id lấy từ tài liệu của nhà cung cấp.
- `pricing`: bắt buộc cho **mọi** model đã dùng, đơn vị USD / 1 triệu token, lấy từ trang giá của nhà cung cấp. Thiếu giá thì gateway không biết đặt trước budget, nên coi như chưa cấu hình.
- `tasks.keyword_variants`: sửa model thật hoặc đặt `llm_variants.enabled: false` trong keywords. Để nguyên chỗ giữ chỗ thì bước này được bỏ qua, có ghi log.

```bash
make admin ARGS="config set llm llm.local.yaml"
make admin ARGS="secret set deepseek"     # tên = providers.<provider>.secret
```

Budget mặc định là $0.5 SERP + $3 LLM mỗi run, $10 + $50 mỗi tháng. Đổi bằng `config show budget` → sửa → `config set budget <file>`.

Config mới chỉ áp dụng cho run tạo **sau** lúc đó, vì mỗi run ghim version cấu hình.

## 4. Kiểm tra trước khi chạy

```bash
make admin ARGS="doctor"
```

- `✗` chặn việc chạy thật: DB, blob, KEK, secret dataforseo.
- `⚠` chỉ giới hạn: thiếu LLM nghĩa là chạy rules-only.

Lần chạy đầu `doctor` tự tạo bucket MinIO dev.

## 5. Chạy

Terminal 1:
```bash
make worker
```

Terminal 2:
```bash
make admin ARGS="run create --brands estee_lauder,lancome --city guangzhou --types wholesaler,trading --sources baidu"
make admin ARGS="run wait 1 --out run1.xlsx"   # theo dõi tới khi xong rồi tải Excel
```

- Nên bắt đầu với `--sources baidu`. `bing_cn` chạy được, nhưng mã ngôn ngữ của Bing trên DataForSEO chưa xác nhận.
- `alibaba1688` cần profile đã đăng nhập (mục Tài khoản 1688 ở trên). Không có profile sẵn sàng thì truy vấn 1688 chờ tối đa 4 giờ rồi kết thúc `HUMAN_TIMEOUT`.
- Mỗi nguồn tối đa `max_queries` = 30 truy vấn. Mỗi truy vấn là một task DataForSEO có tính phí. Xem dòng **Chi phí** trong `run status`.

Run đi `queued → running → partial → completed` (hoặc `completed_with_pending` nếu có nguồn bị chặn hoặc hết budget). Khi xong, worker tự tạo file xlsx:

```bash
make admin ARGS="run status 1"            # dòng Export #N ready → lệnh tải có sẵn
make admin ARGS="export download 1 run1.xlsx"
```

Xuất lại theo cấu hình cột mới, ra CSV, hoặc dùng link ký sẵn:

```bash
make admin ARGS="export create 1 --format csv"
make admin ARGS="export create 1 --link signed"   # cần EVIDENCE_LINK_SECRET trong .env
```

## 6. Giới hạn hiện tại

- **Ảnh chụp trang** cần browser pool (`BROWSER_WS_ENDPOINT`). Không có thì vẫn lưu HTML + text làm bằng chứng, chỉ thiếu ảnh.
- **Link "Xem" trong Excel** trỏ tới `PUBLIC_BASE_URL/evidence/<id>`. Trang này chỉ có dữ liệu thật khi API Bước 7 xong. Cột URL nguồn luôn là URL thật.
- Chưa có: LLM batch mode, AMap (tắt mặc định). 1688 đã chạy được nhưng chưa nghiệm thu với tài khoản thật của Bên A.
- Trước khi gửi file cho khách: `make admin ARGS="run quality <id>"` hoặc khung **Kiểm tra chất lượng** ở tab Xuất file. Kết quả "Chưa đạt" thì không gửi.
- Chưa đạt thì xem lý do: `make admin ARGS="run funnel <id>"` cho biết nhà cung cấp rớt ở bước nào và tiêu chí nào thiếu điểm.

## 7. Đợt nhiều thương hiệu (mỗi brand một run)

1. Tạo run → **Nhập Excel**. Cột: Brand (tên Trung, ví dụ 迪奥), Tên sản phẩm (để trống nếu tìm cả brand), Thành phố, Loại hình cung cấp, Nguồn (`baidu; bing_cn; 爱采购`).
2. Đợt 20 thương hiệu Quảng Châu đã có sẵn file `data/local-test/dot-20-thuong-hieu.xlsx` (25 dòng, xếp theo 4 làn sóng). Đặt "Số run chạy cùng lúc" 2–4.
3. Khi các run xong: nút **Tải file tổng hợp của đợt** (trang tiến độ đợt hoặc tab Xuất file của một run trong đợt), hoặc
   ```bash
   make admin ARGS="batch list"
   make admin ARGS="batch export <batchId> nguon-quang-chau.xlsx"
   ```
   File gộp nhà cung cấp trùng giữa các brand: sheet "Nguồn tìm được tại Quảng Châu" mỗi nhà cung cấp một dòng, cột "Đã biết / Chưa biết" để Bên A điền.
4. Bên A gửi lại file đã điền → tải lên **Danh sách đối chiếu** (chỉ dòng "Đã biết" được nhận) → các đợt sau cột "Mới" có ý nghĩa.
- Crawler tuân thủ robots.txt và không vượt CAPTCHA/anti-bot (HĐ 9.4). Trang bị chặn được ghi làm bằng chứng và không tự thử lại. Không cấu hình proxy khi Bên A chưa duyệt (HĐ 6.4).

## 8. Proxy khi cần (HĐ 6.4)

Một số trang danh bạ Trung Quốc (51sole, 11467, huangye88…) chặn hoặc không trả lời IP ngoài Trung Quốc: các trang này đứng ở "chờ tải" và lần chạy không kết thúc. Proxy chỉ được dùng sau khi Bên A duyệt.

Trên web (admin): **Hệ thống → Proxy**
1. **Thêm proxy**: dán mỗi dòng một proxy (`http://user:pass@host:port` hoặc `host:port:user:pass`) → **Thêm**.
2. **Thử**: xem IP ra, quốc gia, độ trễ. Lỗi thì xem lý do ngay trên dòng.
3. **Duyệt**: ghi tham chiếu duyệt của Bên A (email/Zalo) → **Bật proxy**.
4. **Dùng cho tải trang website**: chọn proxy, chọn **Khi cần** (khuyến nghị) hoặc **Luôn luôn** → **Lưu lựa chọn** (tạo version cấu hình Nguồn mới cho các lần chạy sau).

Hoặc bằng dòng lệnh:

```bash
make admin ARGS="proxy add gz http://user@proxy.example.cn:8080"   # hỏi mật khẩu riêng, không hiện trên màn hình
make admin ARGS="proxy test gz"                                     # IP ra, quốc gia, độ trễ
make admin ARGS='proxy approve gz --ref "Email chị A ngày 22/10/2026"'
make admin ARGS="config show sources" > sources.local.yaml          # sửa website.proxy.label: gz
make admin ARGS="config set sources sources.local.yaml"
```

- `use: fallback` (mặc định): tải thẳng trước; chỉ đi qua proxy khi domain đang bị ngắt mạch, trang hết thời gian chờ / lỗi mạng / 503, hoặc trả 403 thuần. `use: always`: mọi trang qua proxy.
- Trang CAPTCHA, trang thử thách hoặc yêu cầu đăng nhập **không bao giờ** được thử lại qua proxy (HĐ 9.4): vẫn lưu làm bằng chứng "bị chặn".
- Bằng chứng tải qua proxy ghi đường ra `proxy:<label>`. Tắt: `make admin ARGS="proxy disable gz"` (worker ngừng dùng trong 5 phút).

