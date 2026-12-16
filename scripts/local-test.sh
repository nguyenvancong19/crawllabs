#!/usr/bin/env bash
# Chạy test local (tương thích bash 3.2, macOS/Linux).
#
#   scripts/local-test.sh ui   [--no-open]  chạy worker + API + web, mở http://localhost:5180 (cấu hình, tạo run, theo dõi)
#   scripts/local-test.sh e2e  [--all]      E2E với SERP/LLM/website giả (miễn phí) → file Excel mẫu
#   scripts/local-test.sh real [tùy chọn]   chạy thật: DataForSEO + website thật (+ LLM nếu đã cấu hình)
#   scripts/local-test.sh status <runId>    tiến độ một run
#   scripts/local-test.sh down              tắt PostgreSQL + MinIO
#
# Tùy chọn của real:
#   --brands estee_lauder,lancome  --city guangzhou  --types wholesaler,trading  --sources baidu
#   --extra "kw1;kw2"  --llm-config llm.local.yaml  --timeout 3600  --yes  --keep-worker  --no-worker
#
# Secret chỉ hỏi một lần (gõ ẩn) và lưu mã hóa trong DB. Đặt DATAFORSEO_LOGIN/DATAFORSEO_PASSWORD
# (hoặc ADMIN_EMAIL/ADMIN_PASSWORD cho tài khoản web) trong môi trường để bỏ qua câu hỏi.
# Không secret nào được ghi ra log.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
OUT_DIR="$ROOT/data/local-test"
COMPOSE=(docker compose -f deploy/compose.dev.yml)
compose() { if [ -f .env ]; then docker compose --env-file .env -f deploy/compose.dev.yml "$@"; else "${COMPOSE[@]}" "$@"; fi; }
WORKER_PID=""
KEEP_WORKER=0
CHILD_PIDS=()

# ---------------------------------------------------------------- output
if [ -t 1 ]; then BOLD=$'\e[1m'; RED=$'\e[31m'; GREEN=$'\e[32m'; YELLOW=$'\e[33m'; RESET=$'\e[0m'; else BOLD=""; RED=""; GREEN=""; YELLOW=""; RESET=""; fi
step() { printf '\n%s==> %s%s\n' "$BOLD" "$*" "$RESET"; }
ok()   { printf '%s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s⚠%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die()  { printf '%s✗ %s%s\n' "$RED" "$*" "$RESET" >&2; exit 1; }

usage() { awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$0"; }

# ---------------------------------------------------------------- prerequisites
check_tools() {
  step "Kiểm tra công cụ"
  command -v node >/dev/null || die "Chưa có Node.js 22 (https://nodejs.org)"
  local major; major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 22 ] || die "Cần Node.js ≥ 22 (đang có $(node -v))"
  command -v pnpm >/dev/null || die "Chưa có pnpm (corepack enable && corepack prepare pnpm@10 --activate)"
  command -v docker >/dev/null || die "Chưa có Docker Desktop"
  command -v curl >/dev/null || die "Chưa có curl"
  ok "node $(node -v), pnpm $(pnpm -v), $(docker --version | cut -d, -f1)"
}

ensure_docker() {
  docker info >/dev/null 2>&1 && return 0
  if [ "$(uname)" = "Darwin" ]; then
    warn "Docker chưa chạy — đang mở Docker Desktop…"
    open -a Docker || true
  fi
  local i
  for i in $(seq 1 60); do
    docker info >/dev/null 2>&1 && { ok "Docker sẵn sàng"; return 0; }
    sleep 2
  done
  die "Docker không khởi động được (mở Docker Desktop rồi chạy lại)"
}

ensure_deps() {
  if [ ! -d node_modules ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
    step "Cài dependency (pnpm install)"
    pnpm install --frozen-lockfile
  fi
}

random_b64() { node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))'; }

# Fills KEY= in .env only when it is empty (never rotates an existing key: that would lose secrets).
fill_env_key() {
  local key="$1" value="$2"
  KEY="$key" VALUE="$value" node -e '
    const fs = require("fs");
    const { KEY, VALUE } = process.env;
    const text = fs.readFileSync(".env", "utf8");
    const re = new RegExp(`^${KEY}=\\s*$`, "m");
    if (re.test(text)) fs.writeFileSync(".env", text.replace(re, `${KEY}=${VALUE}`));
    else if (!new RegExp(`^${KEY}=`, "m").test(text)) fs.appendFileSync(".env", `\n${KEY}=${VALUE}\n`);
  '
}

ensure_env() {
  if [ ! -f .env ]; then
    cp .env.example .env
    ok "Tạo .env từ .env.example"
  fi
  chmod 600 .env
  fill_env_key SECRETS_KEK "$(random_b64)"
  fill_env_key EVIDENCE_LINK_SECRET "$(random_b64)"
  fill_env_key JWT_SECRET "$(random_b64)"
  fill_env_key BROWSER_HOST_TOKEN "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
  [ -n "${SECRETS_KEK:-}" ] || die "SECRETS_KEK rỗng trong .env"
  ok ".env sẵn sàng (KEK đã đặt — sao lưu file .env: mất KEK = mất secret đã lưu)"
}

dev_up() {
  step "PostgreSQL + MinIO (docker compose)"
  compose up -d >/dev/null 2>&1 || die "docker compose up lỗi (chạy: docker compose -f deploy/compose.dev.yml up -d)"
  local i endpoint="${S3_ENDPOINT:-http://127.0.0.1:59000}"
  for i in $(seq 1 60); do
    if "${COMPOSE[@]}" exec -T postgres pg_isready -U sourcing -d sourcing >/dev/null 2>&1 \
      && curl -fsS "$endpoint/minio/health/live" >/dev/null 2>&1; then
      ok "PostgreSQL :${SOURCING_PG_PORT:-55432}, MinIO $endpoint"
      return 0
    fi
    sleep 2
  done
  die "PostgreSQL/MinIO chưa sẵn sàng sau 120s (xem: docker compose -f deploy/compose.dev.yml logs)"
}

migrate() {
  step "Migration"
  pnpm --silent --filter @sourcinghub/db migrate
}

# The admin CLI as a plain node process (no pnpm wrapper): paths resolve from the repo root.
admin() {
  (cd apps/worker && INIT_CWD="$ROOT" node --env-file=../../.env --import tsx src/cli/admin.ts "$@")
}

# ---------------------------------------------------------------- secrets
dataforseo_json() {
  # Reads login and password from stdin (two lines) and prints the secret JSON; nothing on argv.
  node -e '
    const lines = require("fs").readFileSync(0, "utf8").split("\n");
    process.stdout.write(JSON.stringify({ login: lines[0].trim(), password: (lines[1] || "").trim() }));
  '
}

ensure_dataforseo() {
  step "Secret DataForSEO"
  if admin secret list | cut -f1 | grep -qx dataforseo; then
    ok "Đã có secret dataforseo (đổi: make admin ARGS=\"secret set dataforseo\")"
    return 0
  fi
  local login="${DATAFORSEO_LOGIN:-}" password="${DATAFORSEO_PASSWORD:-}"
  if [ -z "$login" ] || [ -z "$password" ]; then
    [ -t 0 ] || die "Chưa có secret dataforseo: đặt DATAFORSEO_LOGIN và DATAFORSEO_PASSWORD hoặc chạy trong terminal"
    echo "Lấy ở app.dataforseo.com → API Access (API login/password, không phải mật khẩu đăng nhập web)."
    read -r -p "DataForSEO API login: " login
    read -r -s -p "DataForSEO API password (ẩn): " password
    echo
  fi
  [ -n "$login" ] && [ -n "$password" ] || die "Thiếu login/password DataForSEO"
  printf '%s\n%s\n' "$login" "$password" | dataforseo_json | admin secret set dataforseo
}

ensure_llm() {
  local config="$1"
  if [ -n "$config" ]; then
    step "Cấu hình LLM"
    [ -f "$config" ] || die "Không thấy file $config (tạo bằng: make admin ARGS=\"config show llm\" > llm.local.yaml)"
    admin config set llm "$config"
  fi
  local report; report="$(admin doctor 2>/dev/null || true)"
  if printf '%s\n' "$report" | grep -q '^⚠ cấu hình llm'; then
    warn "LLM chưa cấu hình (llm.yaml còn chỗ giữ chỗ hoặc thiếu pricing) → run chỉ trích bằng luật. Bật LLM: docs/chay-that.md mục 3, rồi chạy lại với --llm-config llm.local.yaml"
    return 0
  fi
  # Ask for every LLM secret the active config needs but the DB does not have yet.
  local name
  for name in $(printf '%s\n' "$report" | sed -n 's/^⚠ secret \([a-z0-9_-]*\) (LLM.*/\1/p'); do
    [ -t 0 ] || { warn "Thiếu secret $name (LLM) — chạy rules-only"; continue; }
    local key=""
    read -r -s -p "API key cho \"$name\" (Enter = bỏ qua, chạy không LLM): " key
    echo
    if [ -n "$key" ]; then printf '%s' "$key" | admin secret set "$name"; fi
  done
  return 0
}

# ---------------------------------------------------------------- worker
stop_worker() {
  if [ -n "$WORKER_PID" ] && kill -0 "$WORKER_PID" 2>/dev/null; then
    if [ "$KEEP_WORKER" = 1 ]; then
      warn "Worker vẫn chạy (pid $WORKER_PID). Dừng: kill $WORKER_PID"
      return 0
    fi
    echo "Dừng worker (pid $WORKER_PID)…"
    kill -TERM "$WORKER_PID" 2>/dev/null || true
    local i
    for i in $(seq 1 20); do kill -0 "$WORKER_PID" 2>/dev/null || return 0; sleep 1; done
    kill -KILL "$WORKER_PID" 2>/dev/null || true
  fi
}

start_worker() {
  local log="$1"
  step "Khởi động worker (log: ${log#"$ROOT"/})"
  if pgrep -f "src/main.ts" >/dev/null 2>&1; then
    warn "Đã có một worker khác đang chạy; nó cũng sẽ nhận job (không sao)."
  fi
  (cd apps/worker && exec node --env-file=../../.env --import tsx src/main.ts) >"$log" 2>&1 &
  WORKER_PID=$!
  trap stop_worker EXIT
  trap 'exit 130' INT TERM
  local i
  for i in $(seq 1 90); do
    grep -q "worker started" "$log" 2>/dev/null && { ok "Worker chạy (pid $WORKER_PID)"; return 0; }
    kill -0 "$WORKER_PID" 2>/dev/null || { tail -n 30 "$log" >&2; die "Worker dừng ngay khi khởi động"; }
    sleep 1
  done
  tail -n 30 "$log" >&2
  die "Worker không báo 'worker started' sau 90s"
}

# ---------------------------------------------------------------- browser host (1688 profiles)
browser_host_up() {
  step "Máy chủ trình duyệt (container browser-host)"
  echo "Lần đầu build image Chromium mất vài phút…"
  compose --profile browser up -d --build browser-host >"$OUT_DIR/browser-host-build.log" 2>&1 \
    || { tail -n 30 "$OUT_DIR/browser-host-build.log" >&2; die "Build/khởi động browser-host lỗi (log: ${OUT_DIR#"$ROOT"/}/browser-host-build.log)"; }
  local port="${BROWSER_HOST_PORT:-8788}" i
  for i in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1 && break
    [ "$i" = 60 ] && die "browser-host không phản hồi (docker compose -f deploy/compose.dev.yml logs browser-host)"
    sleep 1
  done
  admin host add --id sg --url "http://127.0.0.1:$port" --capacity "${BROWSER_HOST_CAPACITY:-2}" >/dev/null
  ok "browser-host sg chạy tại 127.0.0.1:$port (VNC/CDP chỉ qua API)"
}

# ---------------------------------------------------------------- ui (worker + API + web)
stop_children() {
  local pid i
  for pid in "${CHILD_PIDS[@]:-}"; do
    [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null || true
  done
  # The worker finishes its current jobs and releases their locks; a hard kill leaves them locked.
  for i in $(seq 1 20); do
    local alive=0
    for pid in "${CHILD_PIDS[@]:-}"; do
      [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && alive=1
    done
    [ "$alive" = 0 ] && return 0
    sleep 1
  done
  for pid in "${CHILD_PIDS[@]:-}"; do
    [ -n "$pid" ] && kill -KILL "$pid" 2>/dev/null || true
  done
}

# Locks left by a worker that was killed (graphile-worker only frees them after 4 h) keep whole
# queues — e.g. every page of one domain — waiting. With no local worker running every lock is
# stale; otherwise only locks older than 15 min (no job runs that long) are released.
release_stale_locks() {
  local age="15 minutes" released
  pgrep -f "import tsx src/main.ts" >/dev/null 2>&1 || age="0 seconds"
  released="$(compose exec -T postgres psql -U sourcing -d sourcing -tAq -c "
    SELECT count(*) FROM (
      SELECT graphile_worker.force_unlock_workers(array_agg(DISTINCT locked_by))
      FROM graphile_worker._private_jobs
      WHERE locked_by IS NOT NULL AND locked_at <= now() - interval '$age'
      HAVING count(*) > 0
    ) s;" 2>/dev/null || echo 0)"
  [ "${released:-0}" != 0 ] && ok "Đã nhả job bị khóa bởi worker cũ (đã tắt đột ngột)"
  return 0
}

# start_child <name> <log> <dir> <command…>: one process per service, no wrapper (clean shutdown).
start_child() {
  local name="$1" log="$2" dir="$3"
  shift 3
  (cd "$dir" && exec "$@") >"$log" 2>&1 &
  CHILD_PIDS+=("$!")
  ok "$name chạy (pid $!, log: ${log#"$ROOT"/})"
}

wait_http() {
  local url="$1" name="$2" log="$3" i
  for i in $(seq 1 60); do
    curl -fsS "$url" >/dev/null 2>&1 && return 0
    sleep 1
  done
  tail -n 30 "$log" >&2
  die "$name không phản hồi tại $url sau 60s"
}

ensure_admin_user() {
  step "Tài khoản đăng nhập web"
  if admin user list | grep -q $'\tadmin\tactive$'; then
    ok "Đã có tài khoản admin: $(admin user list | awk -F'\t' '$3=="admin" && $4=="active" {print $2}' | paste -sd, -)"
    return 0
  fi
  local email="${ADMIN_EMAIL:-}" password="${ADMIN_PASSWORD:-}"
  if [ -z "$email" ]; then
    [ -t 0 ] || die "Chưa có admin: đặt ADMIN_EMAIL và ADMIN_PASSWORD hoặc chạy trong terminal"
    read -r -p "Email admin để đăng nhập web: " email
  fi
  if [ -n "$password" ]; then
    printf '%s\n' "$password" | admin user create --email "$email" --role admin
  else
    admin user create --email "$email" --role admin
  fi
}

cmd_ui() {
  local open_browser=1
  [ "${1:-}" = "--no-open" ] && open_browser=0
  check_tools
  ensure_docker
  ensure_deps
  ensure_env
  dev_up
  migrate
  mkdir -p "$OUT_DIR"
  ensure_admin_user
  local stamp; stamp="$(date +%Y%m%d-%H%M%S)"
  trap stop_children EXIT
  trap 'exit 130' INT TERM

  step "Khởi động dịch vụ"
  release_stale_locks
  browser_host_up
  start_child "Worker" "$OUT_DIR/worker-$stamp.log" apps/worker node --env-file=../../.env --import tsx src/main.ts
  start_child "API" "$OUT_DIR/api-$stamp.log" apps/api node --env-file=../../.env --import tsx src/server.ts
  wait_http "http://127.0.0.1:${PORT:-8000}/api/v1/ready" "API" "$OUT_DIR/api-$stamp.log"
  start_child "Web" "$OUT_DIR/web-$stamp.log" web node node_modules/vite/bin/vite.js --port 5173 --strictPort
  wait_http "http://localhost:5180/" "Web" "$OUT_DIR/web-$stamp.log"

  printf '\n%sSẵn sàng:%s http://localhost:5180  (Ctrl-C để dừng worker + API + web)\n' "$BOLD" "$RESET"
  echo "  1. Đăng nhập bằng tài khoản admin ở trên."
  echo "  2. Cài đặt → Nguồn dữ liệu: nhập API login/password DataForSEO."
  echo "  3. (Tùy chọn) Cấu hình → llm: điền model + pricing, Cài đặt → LLM: nhập API key."
  echo "  4. Lần chạy → Tạo lần chạy → theo dõi trực tiếp → tab Xuất file để tải Excel."
  echo "  5. 1688: Trình duyệt & tài khoản → tạo profile (máy chủ sg) → Khởi động → Đăng nhập (VNC)."
  if [ "$open_browser" = 1 ] && command -v open >/dev/null; then open "http://localhost:5180" || true; fi
  # Stay in the foreground; a crashed service ends the session with its log tail.
  while :; do
    local pid
    for pid in "${CHILD_PIDS[@]}"; do
      if ! kill -0 "$pid" 2>/dev/null; then
        warn "Một dịch vụ đã dừng (pid $pid) — xem log trong ${OUT_DIR#"$ROOT"/}/"
        exit 1
      fi
    done
    sleep 2
  done
}

# ---------------------------------------------------------------- commands
cmd_e2e() {
  local all=0
  [ "${1:-}" = "--all" ] && all=1
  check_tools
  ensure_docker
  ensure_deps
  dev_up
  mkdir -p "$OUT_DIR"
  if [ "$all" = 1 ]; then
    step "Toàn bộ kiểm tra (typecheck + lint + test + openapi-check)"
    E2E_EXPORT_DIR="$OUT_DIR" pnpm check
  else
    step "Test xuất Excel + core"
    pnpm --silent --filter @sourcinghub/export test
    pnpm --silent --filter @sourcinghub/core exec vitest run test/extract-run.test.ts
    step "E2E worker: từ khóa → SERP giả → website giả → LLM giả → snapshot → Excel trên MinIO"
    local log="$OUT_DIR/e2e-$(date +%Y%m%d-%H%M%S).log" rc=0
    E2E_EXPORT_DIR="$OUT_DIR" pnpm --silent --filter @sourcinghub/worker exec vitest run >"$log" 2>&1 || rc=$?
    # Job logs are noisy; show the test tree and the summary, keep the rest in the log file.
    grep -E '✓|×|❯|Test Files|Tests |FAIL|AssertionError|Error:' "$log" | grep -vE '^\[(job|worker)\(' || true
    [ "$rc" = 0 ] || die "E2E worker lỗi — log đầy đủ: ${log#"$ROOT"/}"
  fi
  ok "E2E xanh. File Excel mẫu (dữ liệu giả):"
  ls -1 "$OUT_DIR"/e2e-export-*.xlsx 2>/dev/null | sed 's/^/   /' || true
}

cmd_real() {
  local brands="estee_lauder,lancome" city="guangzhou" types="wholesaler,trading" sources="baidu"
  local extra="" llm_config="" timeout=3600 yes=0 no_worker=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --brands) brands="$2"; shift 2 ;;
      --city) city="$2"; shift 2 ;;
      --types) types="$2"; shift 2 ;;
      --sources) sources="$2"; shift 2 ;;
      --extra) extra="$2"; shift 2 ;;
      --llm-config) llm_config="$2"; shift 2 ;;
      --timeout) timeout="$2"; shift 2 ;;
      --yes|-y) yes=1; shift ;;
      --keep-worker) KEEP_WORKER=1; shift ;;
      --no-worker) no_worker=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Tùy chọn không rõ: $1" ;;
    esac
  done

  check_tools
  ensure_docker
  ensure_deps
  ensure_env
  dev_up
  migrate
  mkdir -p "$OUT_DIR"
  local stamp; stamp="$(date +%Y%m%d-%H%M%S)"

  # The worker installs the graphile-worker schema, which doctor checks.
  if [ "$no_worker" = 0 ]; then release_stale_locks; start_worker "$OUT_DIR/worker-$stamp.log"; fi
  ensure_dataforseo
  ensure_llm "$llm_config"

  step "Kiểm tra trước khi chạy (doctor)"
  admin doctor || die "doctor báo lỗi (✗) — sửa rồi chạy lại"

  step "Run sẽ tạo"
  echo "  brands:  $brands"
  echo "  city:    $city"
  echo "  types:   $types"
  echo "  sources: $sources${extra:+   extra: $extra}"
  echo "  budget mỗi run (USD): $(admin config show budget | sed -n '/^per_run:/,/^[a-z]/p' | grep -E '^[[:space:]]+(serp|llm):' | tr -s ' ' | tr '\n' ' ')"
  echo "  Mỗi truy vấn SERP là một task DataForSEO tính phí (tối đa max_queries = $(admin config show keywords | sed -n 's/^max_queries: //p') / nguồn)."
  if [ "$yes" = 0 ]; then
    [ -t 0 ] || die "Không có terminal để xác nhận — thêm --yes"
    local answer=""
    read -r -p "Chạy thật (có tính phí)? [y/N] " answer
    case "$answer" in y|Y|yes|YES) ;; *) echo "Đã hủy."; exit 0 ;; esac
  fi

  local args=(run create --brands "$brands" --city "$city" --types "$types" --sources "$sources" --id-only)
  [ -n "$extra" ] && args+=(--extra "$extra")
  local run_id; run_id="$(admin "${args[@]}")"
  [[ "$run_id" =~ ^[0-9]+$ ]] || die "Không tạo được run: $run_id"
  ok "Run #$run_id đã tạo"

  step "Theo dõi run #$run_id (Ctrl-C để thoát; run vẫn nằm trong DB)"
  local file="$OUT_DIR/run-$run_id-$stamp.xlsx" rc=0
  admin run wait "$run_id" --timeout "$timeout" --out "$file" || rc=$?
  case "$rc" in
    0) ok "Xong. Excel: ${file#"$ROOT"/}" ;;
    3) warn "Hết thời gian chờ. Xem tiếp: scripts/local-test.sh status $run_id (cần worker chạy: make worker)" ;;
    *) warn "Run hoặc export không thành công — xem log worker: ${OUT_DIR#"$ROOT"/}/worker-$stamp.log" ;;
  esac
  return "$rc"
}

cmd_status() {
  [ -n "${1:-}" ] || die "Cần runId: scripts/local-test.sh status <runId>"
  ensure_env
  admin run status "$1"
}

case "${1:-help}" in
  ui) shift; cmd_ui "$@" ;;
  e2e) shift; cmd_e2e "$@" ;;
  real) shift; cmd_real "$@" ;;
  status) shift; cmd_status "$@" ;;
  down) compose --profile browser down ;;
  help|-h|--help) usage ;;
  *) usage; exit 2 ;;
esac
