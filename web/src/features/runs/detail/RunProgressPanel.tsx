import type { RunProgress } from "@/api/types";
import { StatTile } from "@/components/common/StatTile";
import { Progress } from "@/components/ui/progress";
import { formatInt, formatPercent, formatUsd, formatUsdPrecise, formatVnd } from "@/lib/format";
import { TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { useMeta } from "@/meta/useMeta";

import { completionRatio, runCostLabel, querySegments, usdToVnd, type Segment } from "../progress";

function Legend({ segments }: { segments: Segment[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {segments.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn("size-2.5 rounded-sm", TONE_CLASS[s.tone], s.key === "pending" ? "border border-input bg-muted" : "bg-current")} />
          <span className="text-muted-foreground">{s.label}</span>
          <span className="tabular font-semibold">{formatInt(s.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Query-stage progress; downstream URL work continues after this bar reaches 100%. */
/** Why search results were dropped before fetching (worker discover / core serp-filter). */
const REASON_LABELS: Record<string, string> = {
  ads: "quảng cáo", other_serp_block: "khối SERP khác", invalid_url: "URL không hợp lệ", excluded_domain: "tên miền loại trừ", outside_b2b: "ngoài nhánh B2B",
  gambling: "cá cược", blocked_app_game: "app / game", blocked_big_tech: "trang công nghệ lớn", blocked_jobs: "tuyển dụng",
  blocked_forums_qa: "diễn đàn / hỏi đáp", blocked_flowers_gifts: "shop hoa / quà", blocked_title: "tiêu đề không liên quan",
  no_chinese: "không có tiếng Trung", no_brand_mention: "không nhắc brand",
};

export function RunProgressPanel({ progress, runStatus, isExcelBatch = false }: { progress: RunProgress; runStatus?: string; isExcelBatch?: boolean }) {
  const { data: meta } = useMeta();
  const q = progress.queries;
  const segments = querySegments(q);
  const done = completionRatio(q);
  const vnd = usdToVnd(progress.cost_usd, meta?.currency.usd_to_vnd);
  const summary = segments.filter((s) => s.value > 0).map((s) => `${s.label} ${s.value}`).join(", ");
  const finished = q.ok + q.error + q.blocked + (q.skipped ?? 0);
  const source = progress.alibaba1688;
  const pipeline = progress.pipeline;
  const active = runStatus === "running" || runStatus === "partial";

  return (
    <section aria-labelledby="progress-title" className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="progress-title" className="text-base font-semibold">Tiến độ truy vấn</h2>
        <p className="tabular text-sm text-muted-foreground">
          <span className="text-2xl font-semibold text-foreground">{formatPercent(done)}</span> tiến độ · {formatInt(finished)}/{formatInt(q.total)} truy vấn đã kết thúc
        </p>
      </div>
      <Progress className="h-3" value={done * 100} aria-label="Tiến độ truy vấn toàn bộ lần chạy" aria-valuetext={`${formatPercent(done)}; ${summary || "chưa có truy vấn"}`} />
      <Legend segments={segments} />
      {done === 1 && active && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">Đã xong truy vấn tìm kiếm{isExcelBatch ? " và nhường lượt tìm kiếm cho bộ Excel tiếp theo" : ""}. Lần chạy còn đọc URL, trích xuất hoặc tổng hợp kết quả; số nhà cung cấp hiện tại chưa phải kết quả cuối.</p>}
      {pipeline && <div className="space-y-2 rounded-lg border p-3 text-sm">
        <p className="font-medium">Tiến độ đọc URL và trích xuất</p>
        <p>{formatInt(pipeline.total_urls - pipeline.pending_urls)}/{formatInt(pipeline.total_urls)} URL đã xử lý · {formatInt(pipeline.pending_urls)} chờ đọc · {formatInt(pipeline.fetched_urls)} đọc được · {formatInt(pipeline.blocked_urls)} bị chặn · {formatInt(pipeline.error_urls)} lỗi · {formatInt(pipeline.skipped_urls)} bỏ qua</p>
        <p>{formatInt(pipeline.extract_pending)} trang chờ trích xuất · {formatInt(pipeline.human_pending)} việc chờ người</p>
        <p className="text-xs text-muted-foreground">Có gồm URL chuyển tiếp và trang con. Đợt Excel giới hạn số bộ đang tìm kiếm; đọc URL và trích xuất tiếp tục chạy nền sau khi truy vấn đạt 100%.</p>
      </div>}
      {progress.serp && <div className="space-y-1 text-sm">
        <p>Bing/Baidu: <strong>{formatInt(progress.serp.quota_basis === "unique" ? progress.serp.kept_urls : progress.serp.raw_urls)}/{formatInt(progress.serp.max_raw_urls)}</strong> {progress.serp.quota_basis === "unique" ? "URL mới sau gộp trùng và loại trước crawl" : "URL thô đưa vào xử lý, trước lọc (cách tính cũ)"}</p>
        <p className="text-muted-foreground">API trả {formatInt(progress.serp.received_urls)} URL · {formatInt(progress.serp.kept_urls)} URL mới đưa vào hàng đợi · {formatInt(progress.serp.duplicate_urls)} trùng · {formatInt(progress.serp.excluded_urls)} loại trước crawl</p>
        {progress.serp.quota_basis === "unique" && <p className="text-xs text-muted-foreground">URL trùng và URL loại trước crawl không chiếm mục tiêu. Đây là số URL, không phải số doanh nghiệp sau gộp. {(progress.serp.overflow_urls ?? 0) > 0 ? `${formatInt(progress.serp.overflow_urls ?? 0)} kết quả vượt mục tiêu không được thêm mới.` : ""}</p>}
        {progress.serp.exclusion_reasons && <p className="text-xs text-muted-foreground">Chi tiết loại trước crawl: {Object.entries(progress.serp.exclusion_reasons).map(([key, count]) => `${REASON_LABELS[key] ?? key}: ${formatInt(count)}`).join(" · ")}</p>}
      </div>}
      {source && <div className="space-y-1 text-sm text-muted-foreground">
        <p>1688: {formatInt(source.processed_urls)}/{formatInt(source.total_urls)} URL đã xử lý · {formatInt(source.shops)} shop · {formatInt(source.skipped_urls)} URL bỏ qua · {formatInt(source.error_urls)} URL lỗi</p>
        <p className="text-xs">Phần trăm tính theo truy vấn đã kết thúc của toàn bộ lần chạy. Số URL bên trên cập nhật trong lúc 1688 đang đọc từng trang.</p>
      </div>}
      {source?.nexscope && <div className="space-y-1 rounded-lg border p-3 text-sm"><p className="font-medium">Nexscope 1688 (độc lập DataForSEO)</p><p>{formatInt(source.nexscope.requests)} request đã gửi · {formatInt(source.nexscope.pages)} trang API đã lưu · {formatInt(source.nexscope.products)} sản phẩm · {formatInt(source.nexscope.duplicates)} shop trùng · {formatInt(source.nexscope.excluded)} sai loại sản phẩm</p><p>{formatInt(source.nexscope.unresolved)} sản phẩm chưa xác định shop · {formatInt(source.nexscope.uncertain)} chưa xác minh nội dung · {formatInt(source.nexscope.overflow)} vượt mục tiêu shop</p><p>Credit nhà cung cấp báo: {source.nexscope.credits} · {source.nexscope.unknown_credit_calls} lần chưa báo credit. Không áp dụng ngân sách credit nội bộ. Xem Discovery log cho lỗi request; chi phí này không quy đổi vào USD DataForSEO.</p></div>}
      {q.waiting > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{formatInt(q.waiting)} truy vấn chờ bạn đăng nhập hoặc giải CAPTCHA trong Việc chờ người. Tiến độ đã xử lý được giữ lại.</p>}
      {progress.apify_cost && <div className="rounded-lg border p-3 text-sm" role="status"><p>Apify đã đồng bộ: {formatUsdPrecise(progress.apify_cost.known_usd)} (đã cộng vào tổng).</p>{progress.apify_cost.pending_runs > 0 && <p>{progress.apify_cost.pending_runs} actor run đang chờ đồng bộ phí; tổng chi phí còn tạm tính.</p>}{progress.apify_cost.unavailable_runs > 0 && <p>{progress.apify_cost.unavailable_runs} actor run chưa lấy được phí. Không coi phần chưa biết là miễn phí.</p>}{progress.apify_cost.reused_runs > 0 && <p>Dùng lại {progress.apify_cost.reused_runs} dataset: phí actor được ghi ở lần chạy gốc, không cộng lần nữa.</p>}</div>}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Nhà cung cấp" value={formatInt(progress.suppliers)} hint={active ? "tạm tính, còn xử lý" : "sau khi gộp trùng"} />
        <StatTile label="Shortlist" value={formatInt(progress.shortlist)} emphasis hint={progress.snapshot_seq ? `snapshot #${progress.snapshot_seq}` : "chưa có snapshot"} />
        <StatTile label="Truy vấn lỗi / chặn" value={`${formatInt(q.error)} / ${formatInt(q.blocked)}`} hint={q.waiting ? `${formatInt(q.waiting)} chờ người` : undefined} />
        <StatTile label="Chi phí hệ thống" value={runCostLabel(progress)} hint={[
          "Chưa gồm credit Nexscope",
          vnd === null ? null : `≈ ${formatVnd(vnd)}`,
          progress.reused_queries ? `dùng lại ${formatInt(progress.reused_queries)} truy vấn · tiết kiệm ~${formatUsd(progress.saved_usd ?? 0)}` : null,
        ].filter(Boolean).join(" · ") || undefined} />
      </dl>
    </section>
  );
}
