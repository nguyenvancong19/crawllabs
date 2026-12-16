-- AI Supplier Sourcing — DDL tham chiếu (PostgreSQL 16)
-- Nguồn sự thật khi triển khai là packages/db/migrations (0001_initial.sql = bản này); file này dùng để review thiết kế (SAD ch.07).
-- Schema graphile_worker do graphile-worker tự tạo, không liệt kê ở đây.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE SCHEMA IF NOT EXISTS sourcing;
SET search_path = sourcing, public;

-- ───────────────────────────── Người dùng & bảo mật ─────────────────────────────

CREATE TABLE app_user (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email         text NOT NULL UNIQUE,
    password_hash text NOT NULL,                                   -- argon2id
    role          text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_token (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     bigint NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    family_id   uuid NOT NULL,                                     -- xoay vòng: dùng lại token cũ → thu hồi cả family
    token_hash  text NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_key (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      bigint NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    label        text NOT NULL,
    key_hash     text NOT NULL UNIQUE,
    scopes       text[] NOT NULL DEFAULT '{}',
    expires_at   timestamptz,
    last_used_at timestamptz,
    revoked_at   timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_secret (
    provider    text PRIMARY KEY,                                  -- openai, deepseek, dataforseo, telegram, ...
    ciphertext  bytea NOT NULL,                                    -- AES-256-GCM
    nonce       bytea NOT NULL,
    key_version integer NOT NULL,                                  -- phiên bản KEK, phục vụ xoay vòng
    updated_by  bigint REFERENCES app_user (id) ON DELETE SET NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_key (
    key         text NOT NULL,
    user_id     bigint NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    endpoint    text NOT NULL,
    request_sha text NOT NULL,
    response    jsonb NOT NULL,
    status_code integer NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, endpoint, key)
);

-- ───────────────────────────── Cấu hình ─────────────────────────────

CREATE TABLE config_version (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind       text NOT NULL CHECK (kind IN ('keywords', 'sources', 'llm', 'classify', 'risk', 'scoring', 'export', 'budget', 'notify')),
    body       jsonb NOT NULL,
    schema_ver text NOT NULL,
    sha256     text NOT NULL,
    is_active  boolean NOT NULL DEFAULT false,
    note       text,
    created_by bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, sha256)
);
CREATE UNIQUE INDEX config_version_one_active ON config_version (kind) WHERE is_active;

CREATE TABLE reference_list (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label      text NOT NULL,
    upload_key text,                                               -- file gốc trên blob store
    item_count integer NOT NULL DEFAULT 0,
    is_active  boolean NOT NULL DEFAULT false,
    created_by bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX reference_list_one_active ON reference_list (is_active) WHERE is_active;

CREATE TABLE reference_list_item (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    list_id    bigint NOT NULL REFERENCES reference_list (id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind IN ('name', 'shop', 'domain', 'phone', 'wechat', 'uscc')),
    raw_value  text NOT NULL,
    norm_value text NOT NULL,
    UNIQUE (list_id, kind, norm_value)
);
CREATE INDEX reference_list_item_lookup ON reference_list_item (kind, norm_value);

CREATE TABLE schedule (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label      text NOT NULL,
    cron       text NOT NULL,
    timezone   text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    input      jsonb NOT NULL,                                     -- cùng schema với body POST /runs
    enabled    boolean NOT NULL DEFAULT true,
    last_run_at timestamptz,
    next_run_at timestamptz,
    created_by bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────────────────────── Run & discovery ─────────────────────────────

CREATE TABLE run (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('draft', 'queued', 'running', 'partial', 'completed',
                                          'completed_with_pending', 'failed', 'cancelled')),
    mode                text NOT NULL DEFAULT 'realtime' CHECK (mode IN ('realtime', 'batch')),
    brand_keys          text[] NOT NULL CHECK (cardinality(brand_keys) > 0),
    city_key            text NOT NULL,
    supplier_types      text[] NOT NULL CHECK (cardinality(supplier_types) > 0),
    criteria            jsonb NOT NULL DEFAULT '{}',
    extra_keywords      text[] NOT NULL DEFAULT '{}',
    sources             text[] NOT NULL,
    config_versions     jsonb NOT NULL,                            -- {kind: config_version.id}
    reference_list_id   bigint REFERENCES reference_list (id) ON DELETE SET NULL,
    keyword_set_sha256  text,
    has_open_human_task boolean NOT NULL DEFAULT false,
    progress            jsonb NOT NULL DEFAULT '{}',
    failure_reason      text,
    schedule_id         bigint REFERENCES schedule (id) ON DELETE SET NULL,
    created_by          bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    started_at          timestamptz,                               -- "hôm nay" của mọi phép tính tuổi DN
    finished_at         timestamptz,
    archived_at         timestamptz
);
CREATE INDEX run_status_idx ON run (status, created_at DESC);

-- Một dòng cho mỗi (run, nguồn, truy vấn): trạng thái hiện tại = log discovery (PL01 §11).
CREATE TABLE query_log (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id          bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,
    source          text NOT NULL,
    query_text      text NOT NULL,
    text_sha256     text NOT NULL,
    origin          text NOT NULL CHECK (origin IN ('template', 'llm', 'extra', 'manual')),
    status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'scheduled', 'running', 'ok', 'error', 'blocked', 'waiting_human', 'skipped')),
    reason_code     text,
    reason_detail   text,
    attempts        integer NOT NULL DEFAULT 0,
    result_count    integer,
    egress          text,
    next_attempt_at timestamptz,
    last_ran_at     timestamptz,
    checkpoint      jsonb,                                         -- 1688: tiến độ dở dang
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, source, text_sha256)
);
CREATE INDEX query_log_run_status_idx ON query_log (run_id, status);

-- Lịch sử từng lần thực thi (số lần chạy lại, lý do từng lần).
CREATE TABLE query_attempt (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    query_log_id  bigint NOT NULL REFERENCES query_log (id) ON DELETE CASCADE,
    attempt_no    integer NOT NULL,
    status        text NOT NULL CHECK (status IN ('ok', 'error', 'blocked', 'waiting_human', 'skipped', 'rescheduled')),
    reason_code   text,
    reason_detail text,
    result_count  integer,
    egress        text,
    started_at    timestamptz NOT NULL,
    finished_at   timestamptz NOT NULL,
    UNIQUE (query_log_id, attempt_no)
);

CREATE TABLE raw_hit (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id       bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,
    source       text NOT NULL,
    url          text NOT NULL,                                    -- đã chuẩn hóa
    url_sha256   text NOT NULL,
    external_id  text,                                             -- shop_id 1688, POI id, account id
    title        text,
    snippet      text,
    best_rank    integer,
    fetch_status text NOT NULL DEFAULT 'pending'
                 CHECK (fetch_status IN ('pending', 'fetched', 'skipped', 'blocked', 'error')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, source, url_sha256)
);

CREATE TABLE raw_hit_query (
    raw_hit_id   bigint NOT NULL REFERENCES raw_hit (id) ON DELETE CASCADE,
    query_log_id bigint NOT NULL REFERENCES query_log (id) ON DELETE CASCADE,
    rank         integer,
    PRIMARY KEY (raw_hit_id, query_log_id)
);

-- ───────────────────────────── Bằng chứng ─────────────────────────────

-- Nội dung (content-addressed). Một nội dung chỉ lưu một lần trên blob store.
CREATE TABLE evidence_blob (
    sha256        text PRIMARY KEY,
    content_type  text NOT NULL,                                   -- text/html, application/json, ...
    charset       text,
    byte_size     integer NOT NULL,
    text_chars    integer,
    key_raw       text NOT NULL,                                   -- evidence/{aa}/{sha}/page.html.gz | data.json.gz
    key_text      text,
    key_shot      text,
    key_thumb     text,
    simhash       bigint,                                          -- tính source group cho trang thư mục
    upload_status text NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'uploaded', 'failed')),
    shot_status   text NOT NULL DEFAULT 'none' CHECK (shot_status IN ('none', 'pending', 'done', 'failed')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    uploaded_at   timestamptz
);
CREATE INDEX evidence_blob_upload_idx ON evidence_blob (created_at) WHERE upload_status <> 'uploaded';

-- Mỗi lần lấy một URL (hoặc một bản ghi nhập tay). Claim tham chiếu bảng này để có URL + ngày thu thập.
CREATE TABLE evidence (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id       bigint REFERENCES run (id) ON DELETE SET NULL,
    raw_hit_id   bigint REFERENCES raw_hit (id) ON DELETE SET NULL,
    parent_id    bigint REFERENCES evidence (id) ON DELETE SET NULL, -- trang phụ (联系我们...) trỏ về trang chính
    source_type  text NOT NULL CHECK (source_type IN ('serp_baidu', 'serp_bing', 'website', 'directory', '1688', 'amap', 'registry', 'manual_social')),
    url          text,
    final_url    text,
    domain       text,
    http_status  integer,
    render_mode  text NOT NULL CHECK (render_mode IN ('http', 'browser', 'cdp', 'api', 'manual')),
    egress       text,
    blob_sha256  text REFERENCES evidence_blob (sha256),
    is_relevant  boolean,
    fetched_at   timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX evidence_run_idx ON evidence (run_id);
CREATE INDEX evidence_blob_idx ON evidence (blob_sha256);
CREATE INDEX evidence_domain_idx ON evidence (domain);

-- ───────────────────────────── LLM & trích xuất ─────────────────────────────

CREATE TABLE llm_batch (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider    text NOT NULL,
    external_id text NOT NULL,
    task        text NOT NULL,
    status      text NOT NULL CHECK (status IN ('submitted', 'in_progress', 'completed', 'failed', 'expired', 'cancelled')),
    item_count  integer NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    UNIQUE (provider, external_id)
);

CREATE TABLE llm_call (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cache_key      text NOT NULL UNIQUE,                           -- sha256(task, prompt_ver, model, schema_ver, input_sha256)
    task           text NOT NULL CHECK (task IN ('keyword_variants', 'extract', 'classify')),
    provider       text NOT NULL,
    model          text NOT NULL,
    prompt_ver     text NOT NULL,
    schema_ver     text NOT NULL,
    input_sha256   text NOT NULL,
    status         text NOT NULL CHECK (status IN ('pending', 'ok', 'invalid', 'error')),
    response       jsonb,
    dropped_fields jsonb,                                          -- field bị loại do kiểm câu trích thất bại
    error          text,
    tokens_in      integer,
    tokens_out     integer,
    cost_usd       numeric(12, 6),
    latency_ms     integer,
    batch_id       bigint REFERENCES llm_batch (id) ON DELETE SET NULL,
    first_run_id   bigint REFERENCES run (id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE extract_pending (
    run_id       bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,
    evidence_id  bigint NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
    enqueued_at  timestamptz NOT NULL DEFAULT now(),
    leased_until timestamptz,                                      -- lease khi extract_flush đang gọi LLM (ch.04 §4.3)
    PRIMARY KEY (run_id, evidence_id)
);

-- Trung tâm của mô hình. Bất biến.
CREATE TABLE claim (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evidence_id     bigint NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
    field           text NOT NULL,
    raw_value       text NOT NULL,
    norm_value      text,
    norm_sha256     text NOT NULL,                                 -- sha256(coalesce(norm_value, raw_value))
    attrs           jsonb NOT NULL DEFAULT '{}',                   -- vd. phone.kind, phone.area_code, uscc.valid, address.parts
    quote           text NOT NULL,
    source_type     text NOT NULL,
    source_group    text NOT NULL,
    extracted_by    text NOT NULL CHECK (extracted_by IN ('llm', 'dom', 'api', 'manual')),
    llm_call_id     bigint REFERENCES llm_call (id) ON DELETE SET NULL,
    collected_at    timestamptz NOT NULL,
    UNIQUE (evidence_id, field, norm_sha256)
);
CREATE INDEX claim_field_norm_idx ON claim (field, norm_value);
CREATE INDEX claim_group_idx ON claim (source_group);

-- ───────────────────────────── Kết quả theo snapshot ─────────────────────────────

-- Định danh ổn định xuyên các run.
CREATE TABLE supplier (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplier_key   text NOT NULL UNIQUE,                           -- uscc: | phone: | domain: | nameaddr:<hash>
    first_seen_run bigint REFERENCES run (id) ON DELETE SET NULL,
    last_seen_run  bigint REFERENCES run (id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE run_snapshot (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id         bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,
    seq            integer NOT NULL,
    config_versions jsonb NOT NULL,                                -- có thể khác run nếu recompute với override
    is_final       boolean NOT NULL DEFAULT false,
    trigger        text NOT NULL CHECK (trigger IN ('incremental', 'recompute', 'finalize')),
    request_id     uuid,                                           -- = recompute_request_id trả về từ POST /runs/{id}/recompute
    result_sha256  text NOT NULL,                                  -- hash nội dung kết quả, kiểm NFR-01
    counts         jsonb NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, seq)
);

CREATE TABLE supplier_version (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    snapshot_id     bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    supplier_id     bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    canonical       jsonb NOT NULL,                                -- {legal_name, name, uscc, phones[], address, domain, wechat[], ...}
    supplier_type   text NOT NULL CHECK (supplier_type IN ('wholesaler', 'distributor', 'trading', 'supply_chain', 'oem', 'retail', 'unrelated')),
    type_source     text NOT NULL,                                 -- rule:<id> | llm
    type_reason     text NOT NULL,
    is_new          boolean NOT NULL,
    new_match       jsonb,                                         -- khóa khớp danh sách đối chiếu nếu is_new=false
    in_shortlist    boolean NOT NULL DEFAULT false,
    shortlist_rank  integer,
    dedup_conflict  boolean NOT NULL DEFAULT false,
    UNIQUE (snapshot_id, supplier_id)
);
CREATE INDEX supplier_version_name_trgm ON supplier_version USING gin ((canonical ->> 'name') gin_trgm_ops);
CREATE INDEX supplier_version_shortlist ON supplier_version (snapshot_id, in_shortlist, shortlist_rank);

CREATE TABLE supplier_claim (
    snapshot_id bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    supplier_id bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    claim_id    bigint NOT NULL REFERENCES claim (id) ON DELETE CASCADE,
    PRIMARY KEY (snapshot_id, supplier_id, claim_id)
);

CREATE TABLE verification (
    snapshot_id   bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    supplier_id   bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    field         text NOT NULL CHECK (field IN ('legal_name', 'phone', 'address', 'uscc')),
    status        text NOT NULL CHECK (status IN ('verified', 'cross_checked', 'unverified', 'conflict')),
    value         text,
    source_groups text[] NOT NULL,
    claim_ids     bigint[] NOT NULL,
    PRIMARY KEY (snapshot_id, supplier_id, field)
);

CREATE TABLE risk_flag (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    snapshot_id bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    supplier_id bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    rule_id     text NOT NULL,
    level       text NOT NULL CHECK (level IN ('critical', 'warning', 'note')),
    message     text NOT NULL,
    claim_id    bigint REFERENCES claim (id) ON DELETE SET NULL,  -- căn cứ: URL + câu trích qua claim → evidence
    computed    jsonb,                                             -- căn cứ khi cờ do tính toán (checksum, mã vùng...)
    CHECK (claim_id IS NOT NULL OR computed IS NOT NULL)
);
CREATE INDEX risk_flag_snapshot_idx ON risk_flag (snapshot_id, supplier_id);

CREATE TABLE score (
    snapshot_id bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    supplier_id bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    total       numeric(5, 2) NOT NULL CHECK (total BETWEEN 0 AND 100),
    breakdown   jsonb NOT NULL,                                    -- {criterion: {weight, s, points, reason, claim_ids[]}, penalty: {...}}
    PRIMARY KEY (snapshot_id, supplier_id)
);

-- ───────────────────────────── Nhập tay & người thao tác ─────────────────────────────

CREATE TABLE upload (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    blob_key     text NOT NULL UNIQUE,
    filename     text NOT NULL,
    content_type text NOT NULL,
    byte_size    integer NOT NULL,
    uploaded_by  bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE manual_lead (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id       bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,  -- lead luôn gắn run; thêm vào run đã xong → tự recompute
    platform     text NOT NULL CHECK (platform IN ('red', 'douyin', 'wechat', 'other')),
    url          text,
    account_id   text,
    display_name text,
    note         text,
    evidence_id  bigint REFERENCES evidence (id) ON DELETE SET NULL,
    submitted_by bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (url IS NOT NULL OR account_id IS NOT NULL)
);

CREATE TABLE registry_entry (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplier_id        bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    found              boolean NOT NULL,                           -- false → cờ NO_LEGAL_ENTITY
    uscc               text,
    legal_name         text,
    reg_status         text,                                       -- 存续 / 在业 / 吊销 / 注销 / ...
    founded_date       date,
    business_scope     text,
    registered_address text,
    source_site        text NOT NULL CHECK (source_site IN ('qichacha', 'tianyancha', 'gsxt', 'other')),
    attachment_id      bigint REFERENCES upload (id) ON DELETE SET NULL,
    evidence_id        bigint REFERENCES evidence (id) ON DELETE SET NULL,
    entered_by         bigint REFERENCES app_user (id) ON DELETE SET NULL,
    entered_at         timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT found OR uscc IS NOT NULL)
);
CREATE INDEX registry_entry_supplier_idx ON registry_entry (supplier_id, entered_at DESC);

-- ───────────────────────────── Trình duyệt & tài khoản (ADR 0011, 0012) ─────────────────────────────

CREATE TABLE browser_host (
    id           text PRIMARY KEY,                                  -- 'sg', 'hk'
    base_url     text NOT NULL,                                     -- URL nội bộ của agent
    token_hash   text NOT NULL,
    capacity     integer NOT NULL CHECK (capacity > 0),
    status       text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'degraded', 'offline')),
    version      text,
    last_seen_at timestamptz
);

CREATE TABLE proxy (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label             text NOT NULL,
    scheme            text NOT NULL CHECK (scheme IN ('http', 'https', 'socks5')),
    host              text NOT NULL,
    port              integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
    username          text,
    secret_ciphertext bytea,                                        -- AES-256-GCM, KEK chung với provider_secret
    secret_nonce      bytea,
    key_version       integer,
    status            text NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'ok', 'error')),
    exit_ip           inet,
    country           text,
    latency_ms        integer,
    last_error        text,
    checked_at        timestamptz,
    approved_by       bigint REFERENCES app_user (id) ON DELETE SET NULL,
    approved_at       timestamptz,
    approval_ref      text,                                         -- tham chiếu email/Zalo duyệt của Bên A (HĐ 6.4)
    enabled           boolean NOT NULL DEFAULT false,
    created_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT enabled OR approved_at IS NOT NULL),
    CHECK (NOT (scheme = 'socks5' AND username IS NOT NULL))        -- Chromium không hỗ trợ SOCKS5 có xác thực
);

CREATE TABLE browser_profile (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    site                  text NOT NULL,                            -- 'alibaba1688'
    label                 text NOT NULL,
    account_label         text NOT NULL,                            -- nhãn hiển thị; không lưu mật khẩu tài khoản
    host_id               text NOT NULL REFERENCES browser_host (id),
    engine                text NOT NULL DEFAULT 'chromium',
    proxy_id              bigint REFERENCES proxy (id) ON DELETE SET NULL,
    locale                text NOT NULL DEFAULT 'zh-CN',
    timezone              text NOT NULL DEFAULT 'Asia/Shanghai',
    window_size           text NOT NULL DEFAULT '1280x800',
    limits                jsonb NOT NULL DEFAULT '{}',              -- pages_per_hour, delay_s, active_hours{start,end,tz}
    status                text NOT NULL DEFAULT 'draft'
                          CHECK (status IN ('draft', 'needs_login', 'ready', 'busy', 'cooling_down', 'disabled', 'error')),
    lease_job_id          bigint,
    lease_expires_at      timestamptz,
    consecutive_captchas  integer NOT NULL DEFAULT 0,
    cooldown_until        timestamptz,
    session_checked_at    timestamptz,
    session_ok            boolean,
    pages_today           integer NOT NULL DEFAULT 0,
    pages_day             date,
    display_no            integer,
    last_used_at          timestamptz,
    last_error            text,
    backup_key            text,
    created_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (host_id, display_no),
    UNIQUE (site, account_label),
    CHECK ((status = 'busy') = (lease_job_id IS NOT NULL))
);
CREATE INDEX browser_profile_pick ON browser_profile (site, status, last_used_at);

-- true nếu limits.active_hours rỗng hoặc ts nằm trong khung giờ (hỗ trợ khung qua nửa đêm).
CREATE FUNCTION in_active_hours(p_limits jsonb, p_ts timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
    ah jsonb := p_limits -> 'active_hours';
    t  time;
    s  time;
    e  time;
BEGIN
    IF ah IS NULL THEN
        RETURN true;
    END IF;
    t := (p_ts AT TIME ZONE COALESCE(ah ->> 'tz', 'Asia/Shanghai'))::time;
    s := (ah ->> 'start')::time;
    e := (ah ->> 'end')::time;
    IF s <= e THEN
        RETURN t >= s AND t < e;
    END IF;
    RETURN t >= s OR t < e;
END $$;

CREATE TABLE human_task (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind           text NOT NULL CHECK (kind IN ('login_1688', 'captcha', 'registry_lookup')),
    status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'done', 'expired', 'cancelled')),
    run_id         bigint REFERENCES run (id) ON DELETE CASCADE,
    browser_profile_id bigint REFERENCES browser_profile (id) ON DELETE CASCADE,
    supplier_id    bigint REFERENCES supplier (id) ON DELETE CASCADE,
    query_log_ids  bigint[] NOT NULL DEFAULT '{}',                 -- các query đang chờ task này
    reason         text,
    vnc_token_hash text,
    vnc_token_exp  timestamptz,
    claimed_by     bigint REFERENCES app_user (id) ON DELETE SET NULL,
    claimed_at     timestamptz,
    resolved_by    bigint REFERENCES app_user (id) ON DELETE SET NULL,
    resolved_at    timestamptz,
    expires_at     timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (kind = 'registry_lookup' OR browser_profile_id IS NOT NULL),
    CHECK (kind <> 'registry_lookup' OR supplier_id IS NOT NULL)
);
CREATE UNIQUE INDEX human_task_one_open_per_profile
    ON human_task (browser_profile_id) WHERE kind IN ('login_1688', 'captcha') AND status IN ('open', 'claimed');
CREATE UNIQUE INDEX human_task_one_open_registry
    ON human_task (supplier_id) WHERE kind = 'registry_lookup' AND status IN ('open', 'claimed');
CREATE INDEX human_task_status_idx ON human_task (status, kind);
CREATE INDEX human_task_query_log_ids_gin ON human_task USING gin (query_log_ids);

-- Duy trì run.has_open_human_task để UI hiển thị huy hiệu "cần người" mà không phải join.
CREATE FUNCTION sync_run_human_task_flag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r bigint := COALESCE(NEW.run_id, OLD.run_id);
BEGIN
    IF r IS NOT NULL THEN
        UPDATE run SET has_open_human_task = EXISTS (
            SELECT 1 FROM human_task WHERE run_id = r AND status IN ('open', 'claimed')
        ) WHERE id = r;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER human_task_sync_run_flag AFTER INSERT OR UPDATE OF status OR DELETE ON human_task
    FOR EACH ROW EXECUTE FUNCTION sync_run_human_task_flag();

-- ───────────────────────────── Vận hành ─────────────────────────────

CREATE TABLE rate_bucket (
    key            text PRIMARY KEY,                               -- src:<source> | dom:<domain> | llm:<provider>:rpm|tpm | serp:<provider>
    capacity       numeric NOT NULL CHECK (capacity > 0),
    refill_per_sec numeric NOT NULL CHECK (refill_per_sec > 0),
    tokens         numeric NOT NULL,
    refilled_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Trả 0 nếu lấy được token, ngược lại trả số giây cần chờ. Bucket chưa tồn tại → tạo từ default.
CREATE FUNCTION rate_take(p_key text, p_cost numeric, p_capacity numeric, p_refill numeric)
RETURNS numeric LANGUAGE plpgsql AS $$
DECLARE
    b     rate_bucket%ROWTYPE;
    avail numeric;
BEGIN
    INSERT INTO rate_bucket (key, capacity, refill_per_sec, tokens)
    VALUES (p_key, p_capacity, p_refill, p_capacity)
    ON CONFLICT (key) DO NOTHING;

    SELECT * INTO b FROM rate_bucket WHERE key = p_key FOR UPDATE;
    avail := LEAST(b.capacity, b.tokens + EXTRACT(EPOCH FROM clock_timestamp() - b.refilled_at) * b.refill_per_sec);

    IF avail >= p_cost THEN
        UPDATE rate_bucket SET tokens = avail - p_cost, refilled_at = clock_timestamp() WHERE key = p_key;
        RETURN 0;
    END IF;

    UPDATE rate_bucket SET tokens = avail, refilled_at = clock_timestamp() WHERE key = p_key;
    RETURN (p_cost - avail) / b.refill_per_sec;
END $$;

CREATE TABLE source_health (
    key                  text PRIMARY KEY,                         -- src:<source> | dom:<domain>
    state                text NOT NULL DEFAULT 'closed' CHECK (state IN ('closed', 'open', 'half_open')),
    consecutive_failures integer NOT NULL DEFAULT 0,
    cooldown_s           integer NOT NULL DEFAULT 600,
    max_cooldown_s       integer NOT NULL DEFAULT 7200,
    opened_at            timestamptz,
    open_until           timestamptz,
    last_reason          text,
    updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_usage (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id     bigint REFERENCES run (id) ON DELETE SET NULL,
    service    text NOT NULL,                                      -- dataforseo:baidu | llm:deepseek | amap | ...
    units      bigint NOT NULL,
    unit_kind  text NOT NULL,                                      -- task | token_in | token_out | request
    cost_usd   numeric(12, 6) NOT NULL DEFAULT 0,
    status     text NOT NULL DEFAULT 'committed' CHECK (status IN ('reserved', 'committed', 'released')),
    created_at timestamptz NOT NULL DEFAULT now(),
    settled_at timestamptz
);
CREATE INDEX api_usage_run_idx ON api_usage (run_id, service);
CREATE INDEX api_usage_month_idx ON api_usage (created_at, service);

CREATE TABLE export_file (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id       bigint NOT NULL REFERENCES run (id) ON DELETE CASCADE,
    snapshot_id  bigint NOT NULL REFERENCES run_snapshot (id) ON DELETE CASCADE,
    format       text NOT NULL CHECK (format IN ('xlsx', 'csv')),
    link_mode    text NOT NULL DEFAULT 'ui' CHECK (link_mode IN ('ui', 'signed')),
    link_expires_at timestamptz,                                   -- chỉ với link_mode='signed'
    export_config_version_id bigint NOT NULL REFERENCES config_version (id),
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
    blob_key     text,
    error        text,
    created_by   bigint REFERENCES app_user (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz
);

CREATE TABLE run_event (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id     bigint REFERENCES run (id) ON DELETE CASCADE,         -- null = sự kiện toàn cục
    type       text NOT NULL,
    payload    jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_event_run_idx ON run_event (run_id, id);

-- NOTIFY trong cùng transaction với insert: API LISTEN và đẩy SSE.
CREATE FUNCTION run_event_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('run_events', NEW.id::text);
    RETURN NEW;
END $$;
CREATE TRIGGER run_event_notify AFTER INSERT ON run_event FOR EACH ROW EXECUTE FUNCTION run_event_notify();
